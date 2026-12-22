// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Hex, isAddressEqual, zeroAddress } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { IEntitlementEnforcement } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import {
  getPolicyTypeOfContract,
  getSafePolicyGuardDeployments,
} from '#/modules/policies/domain/policy-deployments.constants';
import { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
  isRootApplicable,
} from '#/modules/policies/domain/utils/policy.utils';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import type {
  CreatePolicyConfigurationRequestPayload,
  CreatePolicyConfigurationRequestResponse,
} from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import type { PolicyConfigurationRequestDto } from '#/modules/policies/routes/entities/policy-configuration-request.dto.entity';
import type { SpaceSafeRequest } from '#/modules/policies/routes/entities/space-safe-request.entity';
import { PolicyConfigurationRequestVerifier } from '#/modules/policies/routes/helpers/policy-configuration-request-verifier.helper';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import {
  assertMember,
  assertSafeInSpace,
} from '#/modules/spaces/domain/space-assert.utils';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

@Injectable()
export class PolicyConfigurationRequestsService {
  private static readonly ROOT_NOT_STORED_MESSAGE =
    'No configuration request is stored for this root';

  private readonly maxPerSpaceSafe: number;

  public constructor(
    @Inject(ISafePolicyGuardConfigurationRequestsRepository)
    private readonly configurationRequestsRepository: ISafePolicyGuardConfigurationRequestsRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(IPolicyIndexerRepository)
    private readonly policyIndexerRepository: IPolicyIndexerRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(PolicyConfigurationRequestVerifier)
    private readonly verifier: PolicyConfigurationRequestVerifier,
    @Inject(IEntitlementEnforcement)
    private readonly entitlements: IEntitlementEnforcement,
  ) {
    this.maxPerSpaceSafe = this.configurationService.getOrThrow<number>(
      'policies.maxConfigurationRequestsPerSpaceSafe',
    );
  }

  /**
   * Stores the configurations of a request once an owner backs their root: a
   * Safe transaction requesting it on the Safe's policy guard, signed by a
   * current owner. One row per transaction and root: re-submitting the same
   * transaction is a no-op, another transaction for a stored root is stored
   * too. Only a workspace whose plan grants `policies` may store one (402
   * otherwise).
   */
  public async create(
    args: SpaceSafeRequest & {
      payload: CreatePolicyConfigurationRequestPayload;
    },
  ): Promise<CreatePolicyConfigurationRequestResponse> {
    const userId = await this.assertMemberOfSafeSpace(args);
    // Before the payload is read or anything upstream is called. Reads stay
    // ungated, so an allowlist stored under the plan still shows without it.
    await this.entitlements.assertFeatureGranted({
      spaceId: args.spaceId,
      featureKey: 'policies',
    });

    const root = configurationRoot(args.payload.configurations);
    this.assertKnownPolicies({
      chainId: args.safe.chainId,
      configurations: args.payload.configurations,
    });
    const isStored = await this.configurationRequestsRepository.exists({
      spaceId: args.spaceId,
      safe: args.safe,
      safeTxHash: args.payload.safeTxHash,
      root,
    });
    if (isStored) {
      return { root };
    }

    await this.verifier.verify({
      safe: args.safe,
      root,
      safeTxHash: args.payload.safeTxHash,
    });
    const stored = await this.configurationRequestsRepository.findRootsBySafe({
      spaceId: args.spaceId,
      safe: args.safe,
    });
    // Another request of a stored root adds no root to the cap.
    if (!stored.includes(root)) {
      await this.assertBelowCap({ safe: args.safe, stored });
    }

    await this.configurationRequestsRepository.create({
      spaceId: args.spaceId,
      chainId: args.safe.chainId,
      safeAddress: args.safe.address,
      safeTxHash: args.payload.safeTxHash,
      root,
      configurations: args.payload.configurations,
      createdBy: userId,
    });

    return { root };
  }

  /**
   * The configurations stored behind {@link args.root} for a Safe in a Space,
   * for a member of that Space. Reads only CGW's own store, and is not gated
   * by the plan: configurations stored under it still show without it.
   */
  public async get(
    args: SpaceSafeRequest & { root: Hex },
  ): Promise<PolicyConfigurationRequestDto> {
    await this.assertMemberOfSafeSpace(args);

    const stored = await this.configurationRequestsRepository.findByRoot({
      spaceId: args.spaceId,
      safe: args.safe,
      root: this.toStoredRoot(args.root),
    });
    if (!stored) {
      throw new HttpExceptionNoLog(
        PolicyConfigurationRequestsService.ROOT_NOT_STORED_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    return { root: stored.root, configurations: stored.configurations };
  }

  /**
   * Deletes a stored request whose root nothing can still apply: never
   * requested, its request rejected or replaced, or expired or invalidated
   * on-chain.
   */
  public async delete(args: SpaceSafeRequest & { root: Hex }): Promise<void> {
    await this.assertMemberOfSafeSpace(args);

    const root = this.toStoredRoot(args.root);
    const stored = await this.configurationRequestsRepository.findRootsBySafe({
      spaceId: args.spaceId,
      safe: args.safe,
    });
    if (!stored.includes(root)) {
      throw new HttpExceptionNoLog(
        PolicyConfigurationRequestsService.ROOT_NOT_STORED_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }
    await this.verifier.assertDiscardable({ safe: args.safe, root });
    await this.configurationRequestsRepository.delete({
      spaceId: args.spaceId,
      safe: args.safe,
      root,
    });
  }

  /**
   * Asserts the caller is a member of the Space, then that the Safe is in it.
   *
   * @returns the id of the caller
   */
  private async assertMemberOfSafeSpace(
    args: SpaceSafeRequest,
  ): Promise<number> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertMember(this.membersRepository, args.spaceId, userId);
    await assertSafeInSpace(this.spaceSafesRepository, {
      spaceId: args.spaceId,
      chainId: args.safe.chainId,
      address: args.safe.address,
    });
    return userId;
  }

  /** {@link root} as stored: lower-cased, as `keccak256` returns it. */
  private toStoredRoot(root: Hex): Hex {
    return `0x${root.slice(2).toLowerCase()}`;
  }

  /**
   * The chain must have a policy engine, and each policy must be a known
   * contract or the zero address, which removes a policy.
   */
  private assertKnownPolicies(args: {
    chainId: string;
    configurations: CreatePolicyConfigurationRequestPayload['configurations'];
  }): void {
    if (getSafePolicyGuardDeployments(args.chainId).length === 0) {
      throw new HttpExceptionNoLog(
        `Policies are not supported on chain ${args.chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }

    const unknownPolicy = args.configurations.find(
      ({ policy }) =>
        !isAddressEqual(policy, zeroAddress) &&
        getPolicyTypeOfContract(args.chainId, policy) === null,
    );
    if (unknownPolicy) {
      throw new HttpExceptionNoLog(
        `Unknown policy contract ${unknownPolicy.policy} on chain ${args.chainId}`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  /**
   * Rejects a new root once the Safe holds the maximum number of active ones:
   * stored roots that are not applied, invalidated or expired on-chain.
   */
  private async assertBelowCap(args: {
    safe: SafeRef;
    stored: ReadonlyArray<Hex>;
  }): Promise<void> {
    const closed = await this.closedRootsOf(args.safe);
    const active = args.stored.filter((root) => !closed.has(root));
    if (active.length >= this.maxPerSpaceSafe) {
      throw new HttpExceptionNoLog(
        `This Safe only allows a maximum of ${this.maxPerSpaceSafe} active policy configuration requests in this space.`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  /**
   * The Safe's roots that can no longer be applied on any guard. None when
   * the indexer cannot be read, so every stored root counts.
   */
  private async closedRootsOf(safe: SafeRef): Promise<Set<Hex>> {
    try {
      // Roots are only read along with at least one guard kind.
      const { roots } = await this.policyIndexerRepository.getState({
        safes: [safe],
        guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
      });
      const now = toSecondsTimestamp(new Date());
      // One entry per guard and root: open on any guard keeps a root active.
      const open = new Set(
        roots
          .filter((root) => isRootApplicable(root, now))
          .map(({ root }) => root),
      );
      return new Set(
        roots.map(({ root }) => root).filter((root) => !open.has(root)),
      );
    } catch (error) {
      this.loggingService.warn({
        message: 'Could not read the configuration roots of a Safe',
        chainId: safe.chainId,
        safeAddress: safe.address,
        error: asError(error).message,
      });
      return new Set();
    }
  }
}
