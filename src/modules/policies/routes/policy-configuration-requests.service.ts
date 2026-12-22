// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Hex, isAddressEqual, zeroAddress } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { IEntitlementEnforcement } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import {
  getPolicyTypeOfContract,
  getSafePolicyGuardDeployments,
} from '#/modules/policies/domain/policy-deployments.constants';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import type { ConfigurationRequestsUsageDto } from '#/modules/policies/routes/entities/configuration-requests-usage.dto.entity';
import type {
  CreatePolicyConfigurationRequestPayload,
  CreatePolicyConfigurationRequestResponse,
} from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import type { PolicyConfigurationRequestDto } from '#/modules/policies/routes/entities/policy-configuration-request.dto.entity';
import type { SpaceSafeRequest } from '#/modules/policies/routes/entities/space-safe-request.entity';
import { PolicyConfigurationRequestVerifier } from '#/modules/policies/routes/helpers/policy-configuration-request-verifier.helper';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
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

  private readonly maxPerSpace: number;

  public constructor(
    @Inject(ISafePolicyGuardConfigurationRequestsRepository)
    private readonly configurationRequestsRepository: ISafePolicyGuardConfigurationRequestsRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(PolicyConfigurationRequestVerifier)
    private readonly verifier: PolicyConfigurationRequestVerifier,
    @Inject(IEntitlementEnforcement)
    private readonly entitlements: IEntitlementEnforcement,
  ) {
    this.maxPerSpace = this.configurationService.getOrThrow<number>(
      'policies.maxConfigurationRequestsPerSpace',
    );
  }

  /**
   * How many configuration requests the Space stores, and the most it may
   * store, so a client can refuse a change before it is signed.
   */
  public async getUsage(args: {
    spaceId: Space['id'];
    authPayload: AuthPayload;
  }): Promise<ConfigurationRequestsUsageDto> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await assertMember(this.membersRepository, args.spaceId, userId);

    return {
      stored: await this.configurationRequestsRepository.countBySpace(
        args.spaceId,
      ),
      limit: this.maxPerSpace,
    };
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
    await this.assertBelowCap(args.spaceId);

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
   * Rejects a new request once the Space stores the maximum number of
   * requests, across all its Safes and statuses.
   */
  private async assertBelowCap(spaceId: Space['id']): Promise<void> {
    const stored =
      await this.configurationRequestsRepository.countBySpace(spaceId);
    if (stored >= this.maxPerSpace) {
      throw new HttpExceptionNoLog(
        `This Workspace only allows a maximum of ${this.maxPerSpace} stored policy configuration requests.`,
        HttpStatus.BAD_REQUEST,
      );
    }
  }
}
