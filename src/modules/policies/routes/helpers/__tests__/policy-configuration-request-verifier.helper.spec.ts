// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import {
  type Address,
  getAddress,
  type Hex,
  keccak256,
  toHex,
  zeroAddress,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import {
  SAFE_QUEUE_SERVICE_MAX_LIMIT,
  SAFE_TRANSACTION_SERVICE_MAX_LIMIT,
} from '#/domain/common/constants';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { getSignature } from '#/domain/common/utils/__tests__/signatures.builder';
import { getAllMultiSendDeployments } from '#/domain/common/utils/deployments';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import {
  multiSendEncoder,
  multiSendTransactionsEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/multi-send-encoder.builder';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';
import type { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import { requestConfigurationEncoder } from '#/modules/policies/domain/contracts/__tests__/encoders/safe-policy-guard-encoder.builder';
import { policyIndexerConfigurationRootBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import { policyIndexerResponseBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import type { PolicyIndexerConfigurationRoot } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import {
  getSafePolicyGuardDeployments,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
} from '#/modules/policies/domain/utils/policy.utils';
import {
  POLICY_CONFIGURATION_REQUEST_ERROR_CODES,
  type PolicyConfigurationRequestErrorMessage,
} from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';
import { PolicyConfigurationRequestVerifier } from '#/modules/policies/routes/helpers/policy-configuration-request-verifier.helper';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

const CHAIN_ID = faker.helpers.arrayElement([...POLICY_ENGINE_CHAIN_IDS]);
const GUARD = faker.helpers.arrayElement(
  getSafePolicyGuardDeployments(CHAIN_ID),
);

type Call = { operation: Operation; to: `0x${string}`; data: Hex };

describe('PolicyConfigurationRequestVerifier', () => {
  const safeRepository: MockedObject<
    Pick<
      ISafeRepository,
      | 'getSafe'
      | 'getMultiSigTransaction'
      | 'getTransactionQueue'
      | 'getMultisigTransactions'
    >
  > = {
    getSafe: vi.fn(),
    getMultiSigTransaction: vi.fn(),
    getTransactionQueue: vi.fn(),
    getMultisigTransactions: vi.fn(),
  };
  const policyIndexerRepository: MockedObject<
    Pick<IPolicyIndexerRepository, 'getState' | 'clearState'>
  > = { getState: vi.fn(), clearState: vi.fn() };
  const delegatesV3Repository: MockedObject<
    Pick<IDelegatesV3Repository, 'getDelegates'>
  > = { getDelegates: vi.fn() };
  const loggingService: MockedObject<Pick<ILoggingService, 'debug' | 'warn'>> =
    { debug: vi.fn(), warn: vi.fn() };
  const indexerLagSeconds = faker.number.int({ min: 60, max: 600 });

  function mockDelegates(delegates: Array<Delegate>): void {
    delegatesV3Repository.getDelegates.mockResolvedValue(
      pageBuilder<Delegate>().with('results', delegates).build(),
    );
  }

  beforeEach(() => {
    mockDelegates([]);
  });

  function verifierWith(
    args: { ethSign: boolean } = { ethSign: true },
  ): PolicyConfigurationRequestVerifier {
    const configurationService = new FakeConfigurationService();
    configurationService.set('features.ethSign', args.ethSign);
    configurationService.set('policies.indexerLagSeconds', indexerLagSeconds);
    return new PolicyConfigurationRequestVerifier(
      safeRepository as MockedObject<ISafeRepository>,
      policyIndexerRepository as MockedObject<IPolicyIndexerRepository>,
      delegatesV3Repository as MockedObject<IDelegatesV3Repository>,
      new MultiSendDecoder(loggingService as MockedObject<ILoggingService>),
      configurationService,
    );
  }

  const owner = privateKeyToAccount(generatePrivateKey());
  const proposer = privateKeyToAccount(generatePrivateKey());
  const root = keccak256(toHex(faker.string.alphanumeric(32)));

  function aSafe(): Safe {
    return safeBuilder()
      .with('owners', [
        owner.address,
        getAddress(faker.finance.ethereumAddress()),
      ])
      .with('guard', GUARD)
      .with('moduleGuard', zeroAddress)
      .build();
  }

  function aRequestCall(
    to: `0x${string}` = GUARD,
    operation: Operation = Operation.CALL,
  ): Call {
    return {
      operation,
      to,
      data: requestConfigurationEncoder().with('configureRoot', root).encode(),
    };
  }

  function anUnrelatedCall(): Call {
    return {
      operation: Operation.CALL,
      to: getAddress(faker.finance.ethereumAddress()),
      data: faker.string.hexadecimal({ length: 72 }) as Hex,
    };
  }

  /** A transaction queued on {@link safe} making {@link call}, confirmed by the owner. */
  async function aQueuedRequest(
    safe: Safe,
    args: { signatureType?: SignatureType; call?: Call } = {},
  ): Promise<MultisigTransaction> {
    const call = args.call ?? aRequestCall();
    return await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', call.to)
      .with('data', call.data)
      .with('operation', call.operation)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .with('proposedByDelegate', null)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType: args.signatureType ?? SignatureType.Eoa,
      });
  }

  /** A MultiSend batch queued on {@link args.safe}, delegatecalled on {@link args.multiSend}. */
  async function aBatchedRequest(args: {
    safe: Safe;
    calls: Array<Call>;
    multiSend?: `0x${string}`;
  }): Promise<MultisigTransaction> {
    return await aQueuedRequest(args.safe, {
      call: {
        operation: Operation.DELEGATE,
        to:
          args.multiSend ??
          faker.helpers.arrayElement(
            getAllMultiSendDeployments({ chainId: CHAIN_ID }),
          ),
        data: multiSendEncoder()
          .with(
            'transactions',
            multiSendTransactionsEncoder(
              args.calls.map((call) => ({ ...call, value: BigInt(0) })),
            ),
          )
          .encode(),
      },
    });
  }

  /** {@link transaction} proposed by {@link proposer} and not yet confirmed. */
  function proposedByProposer(
    transaction: MultisigTransaction,
  ): MultisigTransaction {
    return {
      ...transaction,
      confirmations: [],
      proposedByDelegate: proposer.address,
    };
  }

  function aProposerOf(delegator: `0x${string}`): Delegate {
    return delegateBuilder()
      .with('delegate', proposer.address)
      .with('delegator', delegator)
      .build();
  }

  function mockUpstream(safe: Safe, transaction: MultisigTransaction): void {
    safeRepository.getSafe.mockResolvedValue(safe);
    safeRepository.getMultiSigTransaction.mockResolvedValue(transaction);
  }

  function verify(args: {
    safe: Safe;
    transaction: MultisigTransaction;
    verifier?: PolicyConfigurationRequestVerifier;
  }): Promise<void> {
    return (args.verifier ?? verifierWith()).verify({
      safe: { chainId: CHAIN_ID, address: args.safe.address },
      root,
      safeTxHash: args.transaction.safeTxHash,
    });
  }

  function rejection(
    message: `${PolicyConfigurationRequestErrorMessage}`,
    status = HttpStatus.UNPROCESSABLE_ENTITY,
  ): HttpExceptionNoLog {
    return new HttpExceptionNoLog(message, status, undefined, {
      code: POLICY_CONFIGURATION_REQUEST_ERROR_CODES[message],
    });
  }

  const notSigned = rejection(
    'The Safe transaction is not signed by an owner or proposed by a proposer of one',
  );

  describe('queued request', () => {
    it('should accept one an owner confirmed', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
      expect(safeRepository.getMultiSigTransaction).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeTransactionHash: transaction.safeTxHash,
      });
      expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
    });

    it('should accept one on the policy guard in the module guard slot', async () => {
      const safe = { ...aSafe(), guard: zeroAddress, moduleGuard: GUARD };
      const transaction = await aQueuedRequest(safe);
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should accept an eth_sign confirmation when eth_sign is enabled', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe, {
        signatureType: SignatureType.EthSign,
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should not count an eth_sign confirmation when eth_sign is disabled', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe, {
        signatureType: SignatureType.EthSign,
      });
      mockUpstream(safe, transaction);

      await expect(
        verify({
          safe,
          transaction,
          verifier: verifierWith({ ethSign: false }),
        }),
      ).rejects.toThrow(notSigned);
    });

    it.each([SignatureType.ContractSignature, SignatureType.ApprovedHash])(
      'should accept a %s confirmation of an owner',
      async (signatureType) => {
        const safe = aSafe();
        const transaction = await aQueuedRequest(safe, { signatureType });
        mockUpstream(safe, transaction);

        await expect(verify({ safe, transaction })).resolves.toBeUndefined();
      },
    );

    it.each([
      SignatureType.Eoa,
      SignatureType.ContractSignature,
      SignatureType.ApprovedHash,
    ])(
      'should not count a %s confirmation of a signer who is no longer an owner',
      async (signatureType) => {
        const safe = aSafe();
        const transaction = await aQueuedRequest(safe, { signatureType });
        const withoutSigner = {
          ...safe,
          owners: safe.owners.filter((address) => address !== owner.address),
        };
        mockUpstream(withoutSigner, transaction);

        await expect(
          verify({ safe: withoutSigner, transaction }),
        ).rejects.toThrow(notSigned);
      },
    );

    it('should not count an EOA confirmation that does not recover to its owner', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      const [confirmation] = transaction.confirmations ?? [];
      const forged = {
        ...transaction,
        confirmations: [
          {
            ...confirmation,
            signature: await getSignature({
              signer: privateKeyToAccount(generatePrivateKey()),
              hash: transaction.safeTxHash,
              signatureType: SignatureType.Eoa,
            }),
          },
        ],
      };
      mockUpstream(safe, forged);

      await expect(verify({ safe, transaction: forged })).rejects.toThrow(
        notSigned,
      );
    });

    it('should not count an eth_sign confirmation that does not recover to its owner', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe, {
        signatureType: SignatureType.EthSign,
      });
      const [confirmation] = transaction.confirmations ?? [];
      const forged = {
        ...transaction,
        confirmations: [
          {
            ...confirmation,
            signature: await getSignature({
              signer: privateKeyToAccount(generatePrivateKey()),
              hash: transaction.safeTxHash,
              signatureType: SignatureType.EthSign,
            }),
          },
        ],
      };
      mockUpstream(safe, forged);

      await expect(verify({ safe, transaction: forged })).rejects.toThrow(
        notSigned,
      );
    });

    it('should not count a confirmation without a signature', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      const unsigned = {
        ...transaction,
        confirmations: (transaction.confirmations ?? []).map(
          (confirmation) => ({ ...confirmation, signature: null }),
        ),
      };
      mockUpstream(safe, unsigned);

      await expect(verify({ safe, transaction: unsigned })).rejects.toThrow(
        notSigned,
      );
    });

    it('should accept one proposed by a proposer of an owner', async () => {
      const safe = aSafe();
      const transaction = proposedByProposer(await aQueuedRequest(safe));
      mockUpstream(safe, transaction);
      mockDelegates([aProposerOf(owner.address)]);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
      expect(delegatesV3Repository.getDelegates).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeAddress: safe.address,
        delegate: proposer.address,
      });
    });

    it('should accept one proposed by a proposer of an owner regardless of address case', async () => {
      const safe = aSafe();
      const transaction = proposedByProposer(await aQueuedRequest(safe));
      mockUpstream(safe, transaction);
      // Lowercase is not the checksummed form, cast as the schema would not emit it.
      const lowercaseOwner = owner.address.toLowerCase() as Address;
      mockDelegates([aProposerOf(lowercaseOwner)]);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should reject one proposed by a proposer whose delegator is no longer an owner', async () => {
      const safe = aSafe();
      const transaction = proposedByProposer(await aQueuedRequest(safe));
      mockUpstream(safe, transaction);
      mockDelegates([aProposerOf(getAddress(faker.finance.ethereumAddress()))]);

      await expect(verify({ safe, transaction })).rejects.toThrow(notSigned);
    });

    it('should reject one neither confirmed nor proposed by a proposer', async () => {
      const safe = aSafe();
      const transaction = {
        ...(await aQueuedRequest(safe)),
        confirmations: [],
      };
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(notSigned);
      expect(delegatesV3Repository.getDelegates).not.toHaveBeenCalled();
    });
  });

  describe('transaction', () => {
    it('should reject one neither upstream holds', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      safeRepository.getSafe.mockResolvedValue(safe);
      safeRepository.getMultiSigTransaction.mockRejectedValue(
        new DataSourceError('Not found', HttpStatus.NOT_FOUND),
      );

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The Safe transaction is unknown for this Safe'),
      );
    });

    it('should reject one the Safe Queue Service holds on another chain', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      safeRepository.getSafe.mockResolvedValue(safe);
      safeRepository.getMultiSigTransaction.mockRejectedValue(
        new HttpExceptionNoLog('Transaction not found', HttpStatus.NOT_FOUND),
      );

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The Safe transaction is unknown for this Safe'),
      );
    });

    it('should forward an upstream failure other than not found', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      const error = new DataSourceError(
        'Service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      safeRepository.getSafe.mockResolvedValue(safe);
      safeRepository.getMultiSigTransaction.mockRejectedValue(error);

      await expect(verify({ safe, transaction })).rejects.toBe(error);
    });

    it('should reject one queued on another Safe', async () => {
      const safe = aSafe();
      const otherSafe = {
        ...aSafe(),
        address: getAddress(faker.finance.ethereumAddress()),
      };
      const transaction = await aQueuedRequest(otherSafe);
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The Safe transaction is unknown for this Safe'),
      );
    });

    it('should reject an unexecuted one below the Safe nonce', async () => {
      const safe = { ...aSafe(), nonce: faker.number.int({ min: 1 }) };
      const transaction = await aQueuedRequest(safe);
      mockUpstream({ ...safe, nonce: safe.nonce + 1 }, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The Safe transaction can no longer be executed'),
      );
    });

    it('should reject one whose fields do not hash to its safeTxHash', async () => {
      const safe = aSafe();
      const transaction = {
        ...(await aQueuedRequest(safe)),
        value: faker.string.numeric({ length: 3, exclude: ['0'] }),
      };
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('Invalid safeTxHash'),
      );
    });
  });

  describe('calls', () => {
    it('should reject one requesting another root', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe, {
        call: {
          ...aRequestCall(),
          data: requestConfigurationEncoder().encode(),
        },
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject a delegatecall of the request', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe, {
        call: aRequestCall(GUARD, Operation.DELEGATE),
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject one without data', async () => {
      const safe = aSafe();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('to', GUARD)
        .with('data', null)
        .with('operation', Operation.CALL)
        .with('isExecuted', false)
        .with('nonce', safe.nonce)
        .buildWithConfirmations({
          chainId: CHAIN_ID,
          safe,
          signers: [owner],
          signatureType: SignatureType.Eoa,
        });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject one on a policy guard the Safe has not enabled', async () => {
      const otherGuard = getSafePolicyGuardDeployments(CHAIN_ID).find(
        (guard) => guard !== GUARD,
      )!;
      const safe = { ...aSafe(), guard: otherGuard };
      const transaction = await aQueuedRequest(safe);
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          "The Safe transaction does not target the Safe's policy guard",
        ),
      );
    });

    it('should reject one on an enabled guard that is not a known policy guard', async () => {
      const unknownGuard = getAddress(faker.finance.ethereumAddress());
      const safe = { ...aSafe(), guard: unknownGuard };
      const transaction = await aQueuedRequest(safe, {
        call: aRequestCall(unknownGuard),
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          "The Safe transaction does not target the Safe's policy guard",
        ),
      );
    });

    it('should accept a MultiSend batch that requests the root among other calls', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [anUnrelatedCall(), aRequestCall()],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should reject a batch delegatecalled on a contract other than MultiSend', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall()],
        multiSend: getAddress(faker.finance.ethereumAddress()),
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject a batch that delegatecalls the request', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall(GUARD, Operation.DELEGATE)],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject a batch that requests the root on another contract', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall(getAddress(faker.finance.ethereumAddress()))],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          "The Safe transaction does not target the Safe's policy guard",
        ),
      );
    });
  });

  describe('executed request', () => {
    const now = faker.date.recent();
    const nowSeconds = Math.floor(now.getTime() / 1_000);

    beforeEach(() => {
      vi.useFakeTimers({ now });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** A request built for a new Safe by {@link build}, executed {@link secondsAgo} ago. */
    async function executed(
      build: (safe: Safe) => Promise<MultisigTransaction> = aQueuedRequest,
      secondsAgo = faker.number.int({ min: 0, max: indexerLagSeconds }),
    ): Promise<{ safe: Safe; transaction: MultisigTransaction }> {
      const safe = aSafe();
      const transaction = await build(safe);
      return {
        safe: { ...safe, nonce: safe.nonce + 1 },
        transaction: {
          ...transaction,
          isExecuted: true,
          executionDate: new Date((nowSeconds - secondsAgo) * 1_000),
        },
      };
    }

    function anOpenRoot(): PolicyIndexerConfigurationRoot {
      return policyIndexerConfigurationRootBuilder()
        .with('chainId', CHAIN_ID)
        .with('guard', GUARD)
        .with('root', root)
        .with('status', 'PENDING')
        .with(
          'expiresAt',
          nowSeconds + faker.number.int({ min: 1, max: 1_000 }),
        )
        .build();
    }

    function stateWith(
      roots: Array<PolicyIndexerConfigurationRoot>,
    ): ReturnType<ReturnType<typeof policyIndexerResponseBuilder>['build']> {
      return policyIndexerResponseBuilder().with('roots', roots).build();
    }

    it('should accept one an owner confirmed while the root is pending, from the cached state', async () => {
      const { safe, transaction } = await executed();
      mockUpstream(safe, transaction);
      policyIndexerRepository.getState.mockResolvedValue(
        stateWith([anOpenRoot()]),
      );

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
      expect(policyIndexerRepository.getState).toHaveBeenCalledWith({
        safes: [{ chainId: CHAIN_ID, address: safe.address }],
        guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
      });
      expect(policyIndexerRepository.clearState).not.toHaveBeenCalled();
    });

    it.each([
      ['within', faker.number.int({ min: 0, max: indexerLagSeconds - 1 })],
      ['exactly at', indexerLagSeconds],
    ])(
      'should read the indexer again uncached for an execution %s the indexer lag',
      async (_, secondsAgo) => {
        const { safe, transaction } = await executed(
          aQueuedRequest,
          secondsAgo,
        );
        mockUpstream(safe, transaction);
        let isCleared = false;
        policyIndexerRepository.clearState.mockImplementation(() => {
          isCleared = true;
          return Promise.resolve();
        });
        policyIndexerRepository.getState.mockImplementation(() =>
          Promise.resolve(stateWith(isCleared ? [anOpenRoot()] : [])),
        );

        await expect(verify({ safe, transaction })).resolves.toBeUndefined();
        expect(policyIndexerRepository.clearState).toHaveBeenCalledWith({
          chainId: CHAIN_ID,
          safeAddress: safe.address,
        });
        expect(policyIndexerRepository.getState).toHaveBeenCalledTimes(2);
      },
    );

    it.each([
      ['one second past', indexerLagSeconds + 1],
      [
        'well past',
        indexerLagSeconds + faker.number.int({ min: 2, max: 1_000 }),
      ],
    ])(
      'should not clear the cache for an execution %s the indexer lag',
      async (_, secondsAgo) => {
        const { safe, transaction } = await executed(
          aQueuedRequest,
          secondsAgo,
        );
        mockUpstream(safe, transaction);
        policyIndexerRepository.getState.mockResolvedValue(stateWith([]));

        await expect(verify({ safe, transaction })).rejects.toThrow(
          rejection(
            'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
          ),
        );
        expect(policyIndexerRepository.clearState).not.toHaveBeenCalled();
        expect(policyIndexerRepository.getState).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['applied', 'APPLIED' as const, 1],
      ['invalidated', 'INVALIDATED' as const, 1],
      ['expired', 'PENDING' as const, 0],
    ])(
      'should reject one once the root is %s',
      async (_, status, expiresIn) => {
        const { safe, transaction } = await executed();
        mockUpstream(safe, transaction);
        policyIndexerRepository.getState.mockResolvedValue(
          stateWith([
            { ...anOpenRoot(), status, expiresAt: nowSeconds + expiresIn },
          ]),
        );

        await expect(verify({ safe, transaction })).rejects.toThrow(
          rejection(
            'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
          ),
        );
      },
    );

    it('should reject one whose root is pending on another guard', async () => {
      const { safe, transaction } = await executed();
      mockUpstream(safe, transaction);
      policyIndexerRepository.getState.mockResolvedValue(
        stateWith([
          {
            ...anOpenRoot(),
            guard: getAddress(faker.finance.ethereumAddress()),
          },
        ]),
      );

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
        ),
      );
    });

    it('should check an executed MultiSend batch on the guard of its request call', async () => {
      const { safe, transaction } = await executed((safe) =>
        aBatchedRequest({ safe, calls: [aRequestCall()] }),
      );
      mockUpstream(safe, transaction);
      policyIndexerRepository.getState.mockResolvedValue(
        stateWith([anOpenRoot()]),
      );

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should not accept a proposer for an executed request', async () => {
      const { safe, transaction } = await executed(async (safe) =>
        proposedByProposer(await aQueuedRequest(safe)),
      );
      mockUpstream(safe, transaction);
      mockDelegates([aProposerOf(owner.address)]);
      policyIndexerRepository.getState.mockResolvedValue(
        stateWith([anOpenRoot()]),
      );

      await expect(verify({ safe, transaction })).rejects.toThrow(notSigned);
      expect(delegatesV3Repository.getDelegates).not.toHaveBeenCalled();
    });

    it('should forward a policy indexer failure', async () => {
      const { safe, transaction } = await executed();
      mockUpstream(safe, transaction);
      const error = new DataSourceError(
        'Service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      policyIndexerRepository.getState.mockRejectedValue(error);

      await expect(verify({ safe, transaction })).rejects.toBe(error);
    });
  });

  describe('assertDiscardable', () => {
    const nowSeconds = faker.number.int({
      min: 1_800_000_000,
      max: 1_900_000_000,
    });
    const onChain = rejection(
      'The configuration root is pending or applied on the policy guard, so its configurations cannot be discarded',
      HttpStatus.CONFLICT,
    );
    const queued = rejection(
      "The configuration root is requested by a transaction in the Safe's queue: reject or replace it before discarding the configurations",
      HttpStatus.CONFLICT,
    );

    function aRootOnChain(args: {
      status: PolicyIndexerConfigurationRoot['status'];
      expiresIn: number;
    }): PolicyIndexerConfigurationRoot {
      return policyIndexerConfigurationRootBuilder()
        .with('chainId', CHAIN_ID)
        .with('guard', GUARD)
        .with('root', root)
        .with('status', args.status)
        .with('expiresAt', nowSeconds + args.expiresIn)
        .build();
    }

    function stateWith(
      roots: Array<PolicyIndexerConfigurationRoot>,
    ): ReturnType<ReturnType<typeof policyIndexerResponseBuilder>['build']> {
      return policyIndexerResponseBuilder().with('roots', roots).build();
    }

    function pageOf(
      results: Array<MultisigTransaction>,
    ): ReturnType<
      ReturnType<typeof pageBuilder<MultisigTransaction>>['build']
    > {
      return pageBuilder<MultisigTransaction>()
        .with('results', results)
        .with('next', null)
        .build();
    }

    function mockState(args: {
      safe: Safe;
      roots?: Array<PolicyIndexerConfigurationRoot>;
      queue?: Array<MultisigTransaction>;
      executed?: Array<MultisigTransaction>;
    }): void {
      safeRepository.getSafe.mockResolvedValue(args.safe);
      policyIndexerRepository.clearState.mockResolvedValue();
      policyIndexerRepository.getState.mockResolvedValue(
        stateWith(args.roots ?? []),
      );
      safeRepository.getTransactionQueue.mockResolvedValue(
        pageOf(args.queue ?? []),
      );
      safeRepository.getMultisigTransactions.mockResolvedValue(
        pageOf(args.executed ?? []),
      );
    }

    function assertDiscardable(safe: Safe): Promise<void> {
      return verifierWith().assertDiscardable({
        safe: { chainId: CHAIN_ID, address: safe.address },
        root,
      });
    }

    beforeEach(() => {
      vi.resetAllMocks();
      vi.useFakeTimers({ now: nowSeconds * 1_000 });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should accept a root nothing requests, after reading the indexer again uncached', async () => {
      const safe = aSafe();
      mockState({ safe });

      await expect(assertDiscardable(safe)).resolves.toBeUndefined();
      expect(policyIndexerRepository.clearState).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeAddress: safe.address,
      });
      expect(policyIndexerRepository.getState).toHaveBeenCalledTimes(2);
    });

    it('should refuse a root the uncached state shows pending', async () => {
      const safe = aSafe();
      mockState({ safe });
      policyIndexerRepository.getState
        .mockResolvedValueOnce(stateWith([]))
        .mockResolvedValueOnce(
          stateWith([
            aRootOnChain({
              status: 'PENDING',
              expiresIn: faker.number.int({ min: 1, max: 86_400 }),
            }),
          ]),
        );

      await expect(assertDiscardable(safe)).rejects.toThrow(onChain);
    });

    it.each([
      [
        'pending inside its window',
        'PENDING',
        faker.number.int({ min: 1, max: 86_400 }),
      ],
      ['applied', 'APPLIED', -faker.number.int({ min: 1, max: 86_400 })],
    ] as const)(
      'should refuse a root %s on the guard, from the cached state',
      async (_, status, expiresIn) => {
        const safe = aSafe();
        mockState({ safe, roots: [aRootOnChain({ status, expiresIn })] });

        await expect(assertDiscardable(safe)).rejects.toThrow(onChain);
        expect(policyIndexerRepository.clearState).not.toHaveBeenCalled();
      },
    );

    it.each([
      [
        'pending past its window',
        'PENDING',
        -faker.number.int({ min: 1, max: 86_400 }),
      ],
      ['invalidated', 'INVALIDATED', faker.number.int({ min: 1, max: 86_400 })],
    ] as const)(
      'should accept a root %s on the guard, from the cached state',
      async (_, status, expiresIn) => {
        const safe = aSafe();
        mockState({ safe, roots: [aRootOnChain({ status, expiresIn })] });

        await expect(assertDiscardable(safe)).resolves.toBeUndefined();
        expect(policyIndexerRepository.clearState).not.toHaveBeenCalled();
      },
    );

    it('should refuse a root a queued transaction requests, reading one page of the queue', async () => {
      const safe = aSafe();
      mockState({ safe, queue: [await aQueuedRequest(safe)] });

      await expect(assertDiscardable(safe)).rejects.toThrow(queued);
      expect(safeRepository.getTransactionQueue).toHaveBeenCalledTimes(1);
      expect(safeRepository.getTransactionQueue).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safe,
        limit: SAFE_QUEUE_SERVICE_MAX_LIMIT,
      });
    });

    it('should refuse a root both live on the guard and queued as on-chain', async () => {
      const safe = aSafe();
      mockState({
        safe,
        roots: [
          aRootOnChain({
            status: 'PENDING',
            expiresIn: faker.number.int({ min: 1, max: 86_400 }),
          }),
        ],
        queue: [await aQueuedRequest(safe)],
      });

      await expect(assertDiscardable(safe)).rejects.toThrow(onChain);
    });

    it('should refuse a root a queued MultiSend batch requests', async () => {
      const safe = aSafe();
      mockState({
        safe,
        queue: [
          await aBatchedRequest({
            safe,
            calls: [anUnrelatedCall(), aRequestCall()],
          }),
        ],
      });

      await expect(assertDiscardable(safe)).rejects.toThrow(queued);
    });

    it.each([
      [
        'targets no policy guard',
        async (safe: Safe): Promise<MultisigTransaction> =>
          await aQueuedRequest(safe, {
            call: aRequestCall(getAddress(faker.finance.ethereumAddress())),
          }),
      ],
      [
        'was replaced by an executed nonce',
        async (safe: Safe): Promise<MultisigTransaction> => ({
          ...(await aQueuedRequest(safe)),
          nonce: safe.nonce - 1,
        }),
      ],
    ])('should accept a root whose queued request %s', async (_, build) => {
      const safe = { ...aSafe(), nonce: faker.number.int({ min: 1, max: 99 }) };
      mockState({ safe, queue: [await build(safe)] });

      await expect(assertDiscardable(safe)).resolves.toBeUndefined();
    });

    it.each([
      ['succeeded', true],
      ['has no known outcome', null],
    ])(
      'should refuse a root whose request executed within the indexer lag and %s',
      async (_, isSuccessful) => {
        const safe = aSafe();
        mockState({
          safe,
          executed: [
            { ...(await aQueuedRequest(safe)), isExecuted: true, isSuccessful },
          ],
        });

        await expect(assertDiscardable(safe)).rejects.toThrow(onChain);
      },
    );

    it('should accept a root whose request executed within the indexer lag but reverted', async () => {
      const safe = aSafe();
      mockState({
        safe,
        executed: [
          {
            ...(await aQueuedRequest(safe)),
            isExecuted: true,
            isSuccessful: false,
          },
        ],
      });

      await expect(assertDiscardable(safe)).resolves.toBeUndefined();
    });

    it('should read the executions within the indexer lag', async () => {
      const safe = aSafe();
      mockState({ safe });

      await assertDiscardable(safe);
      expect(safeRepository.getMultisigTransactions).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeAddress: safe.address,
        executionDateGte: new Date(
          (nowSeconds - indexerLagSeconds) * 1_000,
        ).toISOString(),
        limit: SAFE_TRANSACTION_SERVICE_MAX_LIMIT,
      });
    });

    it('should accept a root whose recent executions do not request it', async () => {
      const safe = aSafe();
      mockState({
        safe,
        executed: [
          {
            ...(await aQueuedRequest(safe, { call: anUnrelatedCall() })),
            isExecuted: true,
          },
        ],
      });

      await expect(assertDiscardable(safe)).resolves.toBeUndefined();
    });

    it('should forward a policy indexer failure', async () => {
      const safe = aSafe();
      mockState({ safe });
      const error = new DataSourceError(
        faker.lorem.sentence(),
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      policyIndexerRepository.getState.mockRejectedValue(error);

      await expect(assertDiscardable(safe)).rejects.toBe(error);
    });
  });
});
