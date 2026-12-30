// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import max from 'lodash/max';
import { type Address, getAddress } from 'viem';
import type { z } from 'zod';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { PolicyIndexerApi } from '#/modules/policies/datasources/policy-indexer-api.service';
import {
  type PolicyIndexerConfigurationRoot,
  type PolicyIndexerConfigurationRootRow,
  PolicyIndexerConfigurationRootSchema,
  type PolicyIndexerGuardEnforcedPolicy,
  type PolicyIndexerGuardEnforcedPolicyRow,
  PolicyIndexerGuardEnforcedPolicySchema,
  type PolicyIndexerGuardPolicyChange,
  PolicyIndexerGuardPolicyChangeSchema,
  type PolicyIndexerGuardPolicyKind,
  PolicyIndexerMetaSchema,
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
import { kindsDatedWith } from '#/modules/policies/domain/utils/policy.utils';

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
    const guardPolicyChanges = this.parseRows(
      PolicyIndexerGuardPolicyChangeSchema,
      response.GuardPolicyChange,
      'GuardPolicyChange',
    );
    const guardPolicies = this.parseRows(
      PolicyIndexerGuardEnforcedPolicySchema,
      response.GuardPolicyBinding,
      'GuardPolicyBinding',
    );
    this.warnAboutUndatedPolicies(guardPolicies);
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
      guardPolicyBindings: guardPolicies.map((policy) =>
        this.withUpdatedAt(policy, guardPolicyChanges),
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

  /** Folds the last change of the policy's kind, or of its allowlist, onto it. */
  private withUpdatedAt(
    policy: PolicyIndexerGuardEnforcedPolicyRow,
    changes: ReadonlyArray<PolicyIndexerGuardPolicyChange>,
  ): PolicyIndexerGuardEnforcedPolicy {
    const kinds = kindsDatedWith(policy.kind);
    const dates = changes
      .filter(
        (change) =>
          change.chainId === policy.chainId &&
          change.safe === policy.safe &&
          change.guard === policy.guard &&
          kinds.includes(change.kind),
      )
      .map(({ changedAt }) => changedAt);

    return { ...policy, updatedAt: max(dates) ?? null };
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

  private warnAboutUndatedPolicies(
    policies: ReadonlyArray<PolicyIndexerGuardEnforcedPolicyRow>,
  ): void {
    const undated = policies.filter(({ createdAt }) => createdAt === null);

    if (undated.length > 0) {
      this.loggingService.warn({
        message: 'Policy indexer rows without a readable creation date',
        field: 'GuardPolicyBinding',
        undated: undated.length,
        of: policies.length,
      });
    }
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
