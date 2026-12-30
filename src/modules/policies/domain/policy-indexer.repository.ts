// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import takeWhile from 'lodash/takeWhile';
import { type Address, getAddress, zeroAddress } from 'viem';
import type { z } from 'zod';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { PolicyIndexerApi } from '#/modules/policies/datasources/policy-indexer-api.service';
import {
  PolicyIndexerAllowlistContractSchema,
  type PolicyIndexerConfigurationRoot,
  type PolicyIndexerConfigurationRootRow,
  PolicyIndexerConfigurationRootSchema,
  type PolicyIndexerGuardEnforcedPolicy,
  type PolicyIndexerGuardEnforcedPolicyRow,
  PolicyIndexerGuardEnforcedPolicySchema,
  type PolicyIndexerGuardPolicyKind,
  PolicyIndexerMetaSchema,
  type PolicyIndexerPolicyConfirmation,
  PolicyIndexerPolicyConfirmationSchema,
  type PolicyIndexerRootRequest,
  PolicyIndexerRootRequestSchema,
  PolicyIndexerRowsSchema,
  type PolicyIndexerSafeAllowance,
  type PolicyIndexerSafeAllowanceRow,
  PolicyIndexerSafeAllowanceSchema,
  type PolicyIndexerSafeDelegate,
  PolicyIndexerSafeDelegateSchema,
  type PolicyIndexerState,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';

@Injectable()
export class PolicyIndexerRepository implements IPolicyIndexerRepository {
  constructor(
    private readonly policyIndexerApi: PolicyIndexerApi,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {}

  public async getState(args: {
    safes: ReadonlyArray<SafeRef>;
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>;
  }): Promise<PolicyIndexerState> {
    const safes = this.checksum(args.safes);

    if (safes.length === 0) {
      return {
        meta: [],
        allowances: [],
        delegates: [],
        guardPolicyBindings: [],
        roots: [],
      };
    }

    const raw = await this.policyIndexerApi.getState({
      safes,
      guardPolicyKinds: args.guardPolicyKinds,
    });
    const response = PolicyIndexerRowsSchema.parse(raw);

    const rootRequests = this.parseRows(
      PolicyIndexerRootRequestSchema,
      response.RootRequest,
      'RootRequest',
    );
    const policyConfirmations = this.parseRows(
      PolicyIndexerPolicyConfirmationSchema,
      response.PolicyConfirmation,
      'PolicyConfirmation',
    );
    const allowlistContracts = this.parseRows(
      PolicyIndexerAllowlistContractSchema,
      response.AllowlistContract,
      'AllowlistContract',
    ).map(({ policy }) => policy);
    const delegates = this.parseRows(
      PolicyIndexerSafeDelegateSchema,
      response.SafeDelegate,
      'SafeDelegate',
    );

    return {
      meta: this.parseRows(PolicyIndexerMetaSchema, response._meta, '_meta'),
      allowances: this.parseRows(
        PolicyIndexerSafeAllowanceSchema,
        response.SafeAllowance,
        'SafeAllowance',
      ).map((allowance) =>
        this.withAllowanceDelegateStatus(allowance, delegates),
      ),
      delegates,
      guardPolicyBindings: this.parseRows(
        PolicyIndexerGuardEnforcedPolicySchema,
        response.GuardPolicyBinding,
        'GuardPolicyBinding',
      ).map((policy) =>
        this.withPolicyDates(policy, policyConfirmations, allowlistContracts),
      ),
      roots: this.parseRows(
        PolicyIndexerConfigurationRootSchema,
        response.ConfigurationRoot,
        'ConfigurationRoot',
      ).map((root) => this.withRequestedAt(root, rootRequests)),
    };
  }

  /**
   * Folds the block time of the request that set the root's current `readyAt`
   * onto the root.
   *
   * The same root can be requested again once applied or invalidated, so the
   * request is matched on `readyAt` too, not on the root alone.
   */
  private withRequestedAt(
    root: PolicyIndexerConfigurationRootRow,
    rootRequests: ReadonlyArray<PolicyIndexerRootRequest>,
  ): PolicyIndexerConfigurationRoot {
    const request = rootRequests.find(
      (rootRequest) =>
        rootRequest.chainId === root.chainId &&
        rootRequest.safe === root.safe &&
        rootRequest.guard === root.guard &&
        rootRequest.root === root.root &&
        rootRequest.readyAt === root.readyAt,
    );

    return { ...root, requestedAt: request?.requestedAt ?? null };
  }

  /**
   * Folds the dates of a guard policy onto it.
   *
   * @param confirmations Newest first, as the indexer query orders them.
   */
  private withPolicyDates(
    policy: PolicyIndexerGuardEnforcedPolicyRow,
    confirmations: ReadonlyArray<PolicyIndexerPolicyConfirmation>,
    allowlistContracts: ReadonlyArray<Address>,
  ): PolicyIndexerGuardEnforcedPolicy {
    const onGuard = confirmations.filter((confirmation) =>
      isOnSameGuard(confirmation, policy),
    );
    const onAccess = onGuard.filter((confirmation) =>
      isOnSameAccess(confirmation, policy),
    );
    const sinceLastSet = takeWhile(
      onAccess,
      (confirmation) => confirmation.policy === policy.policy,
    );

    return {
      ...policy,
      createdAt: sinceLastSet.at(-1)?.confirmedAt ?? null,
      updatedAt: this.lastChangeOf(
        isAllowlistRule(policy) ? allowlistContracts : [policy.policy],
        onGuard,
      ),
    };
  }

  /**
   * When one of the contracts was last set, replaced or removed.
   *
   * @param confirmations Of one Safe and guard, newest first.
   */
  private lastChangeOf(
    contracts: ReadonlyArray<Address>,
    confirmations: ReadonlyArray<PolicyIndexerPolicyConfirmation>,
  ): number | null {
    const lastChange = confirmations.find(
      (confirmation, index) =>
        contracts.includes(confirmation.policy) ||
        contracts.includes(
          this.policyBefore(confirmation, confirmations.slice(index + 1)),
        ),
    );

    return lastChange?.confirmedAt ?? null;
  }

  /** The policy a confirmation replaced or removed; the zero address for none. */
  private policyBefore(
    confirmation: PolicyIndexerPolicyConfirmation,
    older: ReadonlyArray<PolicyIndexerPolicyConfirmation>,
  ): Address {
    return (
      older.find((candidate) => isOnSameAccess(candidate, confirmation))
        ?.policy ?? zeroAddress
    );
  }

  /**
   * Folds the delegate's registration onto an allowance.
   */
  private withAllowanceDelegateStatus(
    allowance: PolicyIndexerSafeAllowanceRow,
    delegates: ReadonlyArray<PolicyIndexerSafeDelegate>,
  ): PolicyIndexerSafeAllowance {
    const allowanceDelegateStatus = delegates.find(
      (delegate) =>
        delegate.chainId === allowance.chainId &&
        delegate.safe === allowance.safe &&
        delegate.module === allowance.module &&
        delegate.delegate === allowance.delegate,
    );

    return {
      ...allowance,
      isDelegateActive: allowanceDelegateStatus?.active ?? false,
    };
  }

  public async clearState(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    await this.policyIndexerApi.clearState(args);
  }

  /**
   * The indexer stores addresses checksummed, and a lower-cased address in a
   * filter matches nothing **and returns no error** - so normalising here is
   * what keeps a request from silently answering "this Safe has no policies".
   *
   * Duplicates are dropped: the same pair twice would widen the cache key for no
   * extra rows.
   */
  private checksum(safes: ReadonlyArray<SafeRef>): Array<SafeRef> {
    const unique = new Map<string, SafeRef>();

    for (const safe of safes) {
      const address = getAddress(safe.address);
      unique.set(`${safe.chainId}:${address}`, {
        chainId: safe.chainId,
        address,
      });
    }

    return [...unique.values()];
  }

  /**
   * Validates a root field's rows, dropping the ones it cannot read.
   *
   * Per-row leniency lives here rather than in the schema so the drop can be
   * logged: silently returning fewer policies than the indexer holds is the one
   * failure this whole path must not have.
   */
  private parseRows<T extends z.ZodType>(
    schema: T,
    rows: Array<unknown>,
    field: string,
  ): Array<z.infer<T>> {
    const parsed = rows.map((row) => schema.safeParse(row));
    const dropped = parsed.filter((result) => !result.success);

    if (dropped.length > 0) {
      this.loggingService.warn({
        message: 'Dropped unreadable policy indexer rows',
        field,
        dropped: dropped.length,
        of: rows.length,
        error: dropped[0].error?.message,
      });
    }

    return parsed.flatMap((result) => (result.success ? [result.data] : []));
  }
}

type OnGuard = Pick<
  PolicyIndexerGuardEnforcedPolicyRow,
  'chainId' | 'safe' | 'guard'
>;

type OnAccess = Pick<
  PolicyIndexerGuardEnforcedPolicyRow,
  'target' | 'selector' | 'operation'
>;

function isOnSameGuard(a: OnGuard, b: OnGuard): boolean {
  return a.chainId === b.chainId && a.safe === b.safe && a.guard === b.guard;
}

function isOnSameAccess(a: OnAccess, b: OnAccess): boolean {
  return (
    a.target === b.target &&
    a.selector === b.selector &&
    a.operation === b.operation
  );
}

/** An allowlist is one policy per token and per native recipient. */
function isAllowlistRule({
  kind,
}: PolicyIndexerGuardEnforcedPolicyRow): boolean {
  return kind === 'ERC20_TRANSFER' || kind === 'NATIVE_TRANSFER';
}
