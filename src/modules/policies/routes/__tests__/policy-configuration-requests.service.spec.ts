// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { type Address, getAddress, type Hex, zeroAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { IEntitlementEnforcement } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import { FeatureNotGrantedError } from '#/modules/entitlements/domain/errors/feature-not-granted.error';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import { safePolicyGuardConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/safe-policy-guard-configuration.builder';
import { policyIndexerConfigurationRootBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import { policyIndexerResponseBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import type { PolicyIndexerConfigurationRoot } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import {
  getPolicyContracts,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import type { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
} from '#/modules/policies/domain/utils/policy.utils';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import type { CreatePolicyConfigurationRequestPayload } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import type { PolicyConfigurationRequestVerifier } from '#/modules/policies/routes/helpers/policy-configuration-request-verifier.helper';
import { PolicyConfigurationRequestsService } from '#/modules/policies/routes/policy-configuration-requests.service';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

const POLICY_ENGINE_CHAIN_ID = faker.helpers.arrayElement([
  ...POLICY_ENGINE_CHAIN_IDS,
]);
const KNOWN_POLICY = faker.helpers.arrayElement(
  getPolicyContracts(POLICY_ENGINE_CHAIN_ID),
);
/** No chain has an ID this long, so it has no policy engine. */
const NON_POLICY_ENGINE_CHAIN_ID = faker.string.numeric({
  length: 20,
  allowLeadingZeros: false,
});

describe('PolicyConfigurationRequestsService', () => {
  const configurationRequestsRepository: MockedObject<ISafePolicyGuardConfigurationRequestsRepository> =
    {
      create: vi.fn(),
      exists: vi.fn(),
      findRootsBySafe: vi.fn(),
      findByRoot: vi.fn(),
      findBySafes: vi.fn(),
      delete: vi.fn(),
    };
  const membersRepository: MockedObject<Pick<IMembersRepository, 'findOne'>> = {
    findOne: vi.fn(),
  };
  const spaceSafesRepository: MockedObject<
    Pick<ISpaceSafesRepository, 'existsInSpace'>
  > = { existsInSpace: vi.fn() };
  const policyIndexerRepository: MockedObject<
    Pick<IPolicyIndexerRepository, 'getState'>
  > = { getState: vi.fn() };
  const loggingService: MockedObject<Pick<ILoggingService, 'warn'>> = {
    warn: vi.fn(),
  };
  const verifier: MockedObject<
    Pick<PolicyConfigurationRequestVerifier, 'verify' | 'assertDiscardable'>
  > = { verify: vi.fn(), assertDiscardable: vi.fn() };
  const entitlements: MockedObject<
    Pick<IEntitlementEnforcement, 'assertFeatureGranted'>
  > = { assertFeatureGranted: vi.fn() };
  const maxPerSpaceSafe = faker.number.int({ min: 2, max: 5 });
  const configurationService = new FakeConfigurationService();
  configurationService.set(
    'policies.maxConfigurationRequestsPerSpaceSafe',
    maxPerSpaceSafe,
  );

  const target = new PolicyConfigurationRequestsService(
    configurationRequestsRepository,
    membersRepository as MockedObject<IMembersRepository>,
    spaceSafesRepository as MockedObject<ISpaceSafesRepository>,
    policyIndexerRepository as MockedObject<IPolicyIndexerRepository>,
    configurationService,
    loggingService as MockedObject<ILoggingService>,
    verifier as MockedObject<PolicyConfigurationRequestVerifier>,
    entitlements as MockedObject<IEntitlementEnforcement>,
  );

  const spaceId = faker.number.int({ min: 1, max: 100 });
  const userId = faker.number.int({ min: 1, max: 100 });
  const safe = {
    chainId: POLICY_ENGINE_CHAIN_ID,
    address: getAddress(faker.finance.ethereumAddress()),
  };
  const request = {
    spaceId,
    safe,
    authPayload: new AuthPayload(
      siweAuthPayloadDtoBuilder().with('sub', userId.toString()).build(),
    ),
  };

  /** A payload binding one policy, its transaction verified by default. */
  function validPayload(
    policy: Address = KNOWN_POLICY,
  ): CreatePolicyConfigurationRequestPayload {
    return {
      configurations: [
        policyConfigurationBuilder().with('policy', policy).build(),
      ],
      safeTxHash: faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
      }) as Hex,
    };
  }

  function rootOf(payload: CreatePolicyConfigurationRequestPayload): Hex {
    return configurationRoot(payload.configurations);
  }

  beforeEach(() => {
    vi.resetAllMocks();
    membersRepository.findOne.mockResolvedValue(memberBuilder().build());
    spaceSafesRepository.existsInSpace.mockResolvedValue(true);
    configurationRequestsRepository.create.mockResolvedValue();
    configurationRequestsRepository.exists.mockResolvedValue(false);
    configurationRequestsRepository.findRootsBySafe.mockResolvedValue([]);
    policyIndexerRepository.getState.mockResolvedValue(
      policyIndexerResponseBuilder().build(),
    );
    verifier.verify.mockResolvedValue();
    entitlements.assertFeatureGranted.mockResolvedValue();
  });

  it('should store the configurations of a root', async () => {
    const payload = validPayload();

    await expect(target.create({ ...request, payload })).resolves.toStrictEqual(
      { root: rootOf(payload) },
    );
    expect(verifier.verify).toHaveBeenCalledWith({
      safe,
      root: rootOf(payload),
      safeTxHash: payload.safeTxHash,
    });
    expect(spaceSafesRepository.existsInSpace).toHaveBeenCalledWith({
      spaceId,
      chainId: safe.chainId,
      address: safe.address,
    });
    expect(configurationRequestsRepository.create).toHaveBeenCalledWith({
      spaceId,
      chainId: safe.chainId,
      safeAddress: safe.address,
      safeTxHash: payload.safeTxHash,
      root: rootOf(payload),
      configurations: payload.configurations,
      createdBy: userId,
    });
  });

  it('should not store configurations the verifier rejects', async () => {
    const error = new HttpExceptionNoLog(
      'The Safe transaction is not signed by an owner or proposed by a proposer of one',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
    verifier.verify.mockRejectedValue(error);

    await expect(
      target.create({ ...request, payload: validPayload() }),
    ).rejects.toBe(error);
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
  });

  it('should accept a stored transaction and root again without verifying it', async () => {
    const payload = validPayload();
    configurationRequestsRepository.exists.mockResolvedValue(true);
    verifier.verify.mockRejectedValue(
      new HttpExceptionNoLog(
        'The Safe transaction can no longer be executed',
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    );

    await expect(target.create({ ...request, payload })).resolves.toStrictEqual(
      { root: rootOf(payload) },
    );
    expect(configurationRequestsRepository.exists).toHaveBeenCalledWith({
      spaceId,
      safe,
      safeTxHash: payload.safeTxHash,
      root: rootOf(payload),
    });
    expect(verifier.verify).not.toHaveBeenCalled();
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
  });

  it('should verify and store another transaction of a stored root', async () => {
    const payload = validPayload();
    configurationRequestsRepository.findRootsBySafe.mockResolvedValue([
      rootOf(payload),
    ]);

    await expect(target.create({ ...request, payload })).resolves.toStrictEqual(
      { root: rootOf(payload) },
    );
    expect(verifier.verify).toHaveBeenCalledWith({
      safe,
      root: rootOf(payload),
      safeTxHash: payload.safeTxHash,
    });
    expect(configurationRequestsRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        safeTxHash: payload.safeTxHash,
        root: rootOf(payload),
      }),
    );
  });

  it('should store the removal of a policy', async () => {
    const payload = validPayload(zeroAddress);

    await expect(target.create({ ...request, payload })).resolves.toStrictEqual(
      { root: rootOf(payload) },
    );
    expect(configurationRequestsRepository.create).toHaveBeenCalledWith(
      expect.objectContaining({ configurations: payload.configurations }),
    );
  });

  it('should reject the removal of a policy on a chain without a policy engine', async () => {
    const chainId = NON_POLICY_ENGINE_CHAIN_ID;

    await expect(
      target.create({
        ...request,
        safe: { ...safe, chainId },
        payload: validPayload(zeroAddress),
      }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        `Policies are not supported on chain ${chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    );
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('should reject an unknown policy contract without logging', async () => {
    const policy = getAddress(faker.finance.ethereumAddress());

    await expect(
      target.create({ ...request, payload: validPayload(policy) }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        `Unknown policy contract ${policy} on chain ${safe.chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    );
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('should reject an unknown policy contract after a known one', async () => {
    const policy = getAddress(faker.finance.ethereumAddress());
    const configurations: [PolicyConfiguration, ...Array<PolicyConfiguration>] =
      [
        policyConfigurationBuilder().with('policy', KNOWN_POLICY).build(),
        policyConfigurationBuilder().with('policy', policy).build(),
      ];

    await expect(
      target.create({
        ...request,
        payload: { ...validPayload(), configurations },
      }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        `Unknown policy contract ${policy} on chain ${safe.chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    );
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('should reject a known policy contract on a chain without a policy engine', async () => {
    const chainId = NON_POLICY_ENGINE_CHAIN_ID;

    await expect(
      target.create({
        ...request,
        safe: { ...safe, chainId },
        payload: validPayload(),
      }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        `Policies are not supported on chain ${chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      ),
    );
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('should reject a caller who is not a member of the space', async () => {
    membersRepository.findOne.mockResolvedValue(null);

    await expect(
      target.create({ ...request, payload: validPayload() }),
    ).rejects.toThrow('User is not a member of this workspace');
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
  });

  it('should reject a Safe that is not in the space', async () => {
    spaceSafesRepository.existsInSpace.mockResolvedValue(false);

    await expect(
      target.create({ ...request, payload: validPayload() }),
    ).rejects.toThrow(
      new HttpExceptionNoLog(
        'Safe is not in this workspace',
        HttpStatus.FORBIDDEN,
      ),
    );
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
    expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
  });

  it('should check the policies feature of the space', async () => {
    await target.create({ ...request, payload: validPayload() });

    expect(entitlements.assertFeatureGranted).toHaveBeenCalledWith({
      spaceId,
      featureKey: 'policies',
    });
  });

  it('should reject a space whose plan does not grant policies, before any upstream call', async () => {
    entitlements.assertFeatureGranted.mockRejectedValue(
      new FeatureNotGrantedError('policies'),
    );

    await expect(
      target.create({ ...request, payload: validPayload() }),
    ).rejects.toThrow(new FeatureNotGrantedError('policies'));
    expect(configurationRequestsRepository.exists).not.toHaveBeenCalled();
    expect(
      configurationRequestsRepository.findRootsBySafe,
    ).not.toHaveBeenCalled();
    expect(verifier.verify).not.toHaveBeenCalled();
    expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
    expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
  });

  it('should reject a space whose plan does not grant policies for a transaction it already stores', async () => {
    const payload = validPayload();
    configurationRequestsRepository.exists.mockResolvedValue(true);
    entitlements.assertFeatureGranted.mockRejectedValue(
      new FeatureNotGrantedError('policies'),
    );

    await expect(target.create({ ...request, payload })).rejects.toThrow(
      new FeatureNotGrantedError('policies'),
    );
  });

  it('should reject a space whose plan does not grant policies before validating its policies', async () => {
    entitlements.assertFeatureGranted.mockRejectedValue(
      new FeatureNotGrantedError('policies'),
    );

    await expect(
      target.create({
        ...request,
        payload: validPayload(getAddress(faker.finance.ethereumAddress())),
      }),
    ).rejects.toThrow(new FeatureNotGrantedError('policies'));
  });

  it('should not check the plan of a caller who is not a member of the space', async () => {
    membersRepository.findOne.mockResolvedValue(null);

    await expect(
      target.create({ ...request, payload: validPayload() }),
    ).rejects.toThrow('User is not a member of this workspace');
    expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
  });

  describe('cap', () => {
    const now = faker.date.recent();
    const nowSeconds = Math.floor(now.getTime() / 1_000);

    beforeEach(() => {
      vi.useFakeTimers({ now });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    const capError = new HttpExceptionNoLog(
      `This Safe only allows a maximum of ${maxPerSpaceSafe} active policy configuration requests in this space.`,
      HttpStatus.BAD_REQUEST,
    );

    /** Stores {@link maxPerSpaceSafe} roots for the Safe. */
    function fillCap(): Array<Hex> {
      const stored = Array.from({ length: maxPerSpaceSafe }, () =>
        rootOf(validPayload()),
      );
      configurationRequestsRepository.findRootsBySafe.mockResolvedValue(stored);
      return stored;
    }

    /** The on-chain root of a stored configuration. */
    function onChain(
      root: Hex,
      status: PolicyIndexerConfigurationRoot['status'],
      expiresAt: number,
    ): PolicyIndexerConfigurationRoot {
      return policyIndexerConfigurationRootBuilder()
        .with('root', root)
        .with('status', status)
        .with('expiresAt', expiresAt)
        .build();
    }

    it('should reject a new root once the Safe holds the maximum', async () => {
      fillCap();

      await expect(
        target.create({ ...request, payload: validPayload() }),
      ).rejects.toThrow(capError);
      expect(
        configurationRequestsRepository.findRootsBySafe,
      ).toHaveBeenCalledWith({ spaceId, safe });
      expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
    });

    it('should accept another transaction of a stored root at the maximum', async () => {
      const payload = validPayload();
      configurationRequestsRepository.findRootsBySafe.mockResolvedValue([
        rootOf(payload),
        ...fillCap().slice(1),
      ]);

      await expect(
        target.create({ ...request, payload }),
      ).resolves.toStrictEqual({ root: rootOf(payload) });
      expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
      expect(configurationRequestsRepository.create).toHaveBeenCalled();
    });

    it.each([
      ['applied', 'APPLIED' as const, 1],
      ['invalidated', 'INVALIDATED' as const, 1],
      ['expired', 'PENDING' as const, 0],
    ])(
      'should not count a root that is %s on-chain',
      async (_, status, expiresIn) => {
        const [closed] = fillCap();
        policyIndexerRepository.getState.mockResolvedValue(
          policyIndexerResponseBuilder()
            .with('roots', [onChain(closed, status, nowSeconds + expiresIn)])
            .build(),
        );

        const payload = validPayload();

        await expect(
          target.create({ ...request, payload }),
        ).resolves.toStrictEqual({ root: rootOf(payload) });
        expect(configurationRequestsRepository.create).toHaveBeenCalledWith(
          expect.objectContaining({ root: rootOf(payload) }),
        );
        expect(policyIndexerRepository.getState).toHaveBeenCalledWith({
          safes: [safe],
          guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
        });
      },
    );

    it('should count a root that can still be applied', async () => {
      const [open] = fillCap();
      policyIndexerRepository.getState.mockResolvedValue(
        policyIndexerResponseBuilder()
          .with('roots', [onChain(open, 'PENDING', nowSeconds + 1)])
          .build(),
      );

      await expect(
        target.create({ ...request, payload: validPayload() }),
      ).rejects.toThrow(capError);
    });

    it('should count a root closed on one guard but open on another', async () => {
      const [root] = fillCap();
      policyIndexerRepository.getState.mockResolvedValue(
        policyIndexerResponseBuilder()
          .with('roots', [
            onChain(root, 'APPLIED', nowSeconds + 1),
            onChain(root, 'PENDING', nowSeconds + 1),
          ])
          .build(),
      );

      await expect(
        target.create({ ...request, payload: validPayload() }),
      ).rejects.toThrow(capError);
    });

    it('should count every stored root when the indexer cannot be read', async () => {
      fillCap();
      policyIndexerRepository.getState.mockRejectedValue(new Error('down'));

      await expect(
        target.create({ ...request, payload: validPayload() }),
      ).rejects.toThrow(capError);
      expect(loggingService.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          message: 'Could not read the configuration roots of a Safe',
        }),
      );
    });
  });

  describe('get', () => {
    const stored = safePolicyGuardConfigurationBuilder()
      .with('chainId', safe.chainId)
      .with('safeAddress', safe.address)
      .build();

    beforeEach(() => {
      configurationRequestsRepository.findByRoot.mockResolvedValue(stored);
    });

    it('should return the configurations stored behind a root, matching it lower-cased', async () => {
      const upperCased: Hex = `0x${stored.root.slice(2).toUpperCase()}`;

      await expect(
        target.get({ ...request, root: upperCased }),
      ).resolves.toStrictEqual({
        root: stored.root,
        configurations: stored.configurations,
      });
      expect(configurationRequestsRepository.findByRoot).toHaveBeenCalledWith({
        spaceId,
        safe,
        root: stored.root,
      });
    });

    it('should reject a root that is not stored', async () => {
      const root = configurationRoot([policyConfigurationBuilder().build()]);
      configurationRequestsRepository.findByRoot.mockResolvedValue(null);

      await expect(target.get({ ...request, root })).rejects.toThrow(
        new HttpExceptionNoLog(
          'No configuration request is stored for this root',
          HttpStatus.NOT_FOUND,
        ),
      );
    });

    it('should reject a caller who is not a member of the space, before reading anything', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(
        target.get({ ...request, root: stored.root }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not a member of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(spaceSafesRepository.existsInSpace).not.toHaveBeenCalled();
      expect(configurationRequestsRepository.findByRoot).not.toHaveBeenCalled();
    });

    it('should reject a Safe that is not in the space, before reading anything', async () => {
      spaceSafesRepository.existsInSpace.mockResolvedValue(false);

      await expect(
        target.get({ ...request, root: stored.root }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Safe is not in this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(configurationRequestsRepository.findByRoot).not.toHaveBeenCalled();
    });

    it('should only read: no plan check, no upstream call, no write', async () => {
      await target.get({ ...request, root: stored.root });

      expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
      expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
      expect(verifier.verify).not.toHaveBeenCalled();
      expect(verifier.assertDiscardable).not.toHaveBeenCalled();
      expect(configurationRequestsRepository.create).not.toHaveBeenCalled();
      expect(configurationRequestsRepository.delete).not.toHaveBeenCalled();
    });
  });

  describe('delete', () => {
    const root = configurationRoot([policyConfigurationBuilder().build()]);

    beforeEach(() => {
      configurationRequestsRepository.findRootsBySafe.mockResolvedValue([root]);
      configurationRequestsRepository.delete.mockResolvedValue();
      verifier.assertDiscardable.mockResolvedValue();
    });

    it('should delete a stored root, matching it lower-cased', async () => {
      const upperCased: Hex = `0x${root.slice(2).toUpperCase()}`;

      await expect(
        target.delete({ ...request, root: upperCased }),
      ).resolves.toBeUndefined();
      expect(verifier.assertDiscardable).toHaveBeenCalledWith({ safe, root });
      expect(configurationRequestsRepository.delete).toHaveBeenCalledWith({
        spaceId,
        safe,
        root,
      });
    });

    it('should keep a root that cannot be discarded', async () => {
      const error = new HttpExceptionNoLog(
        faker.lorem.sentence(),
        HttpStatus.CONFLICT,
      );
      verifier.assertDiscardable.mockRejectedValue(error);

      await expect(target.delete({ ...request, root })).rejects.toBe(error);
      expect(configurationRequestsRepository.delete).not.toHaveBeenCalled();
    });

    it('should reject a root that is not stored', async () => {
      configurationRequestsRepository.findRootsBySafe.mockResolvedValue([]);

      await expect(target.delete({ ...request, root })).rejects.toThrow(
        new HttpExceptionNoLog(
          'No configuration request is stored for this root',
          HttpStatus.NOT_FOUND,
        ),
      );
      expect(verifier.assertDiscardable).not.toHaveBeenCalled();
      expect(configurationRequestsRepository.delete).not.toHaveBeenCalled();
    });

    it('should reject a caller who is not a member of the space', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(target.delete({ ...request, root })).rejects.toThrow(
        'User is not a member of this workspace',
      );
      expect(configurationRequestsRepository.delete).not.toHaveBeenCalled();
    });

    it('should reject a Safe that is not in the space', async () => {
      spaceSafesRepository.existsInSpace.mockResolvedValue(false);

      await expect(target.delete({ ...request, root })).rejects.toThrow(
        new HttpExceptionNoLog(
          'Safe is not in this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(configurationRequestsRepository.delete).not.toHaveBeenCalled();
    });
  });
});
