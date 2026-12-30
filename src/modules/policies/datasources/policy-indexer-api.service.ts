// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { CircuitBreakerKeys } from '#/datasources/circuit-breaker/circuit-breaker.keys';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import {
  POLICY_INDEXER_ROW_LIMIT,
  POLICY_INDEXER_STATE_QUERY,
  toPolicyIndexerVariables,
} from '#/modules/policies/datasources/policy-indexer.query';
import {
  PolicyIndexerResponseSchema,
  ROW_FIELDS,
  RowLocationSchema,
} from '#/modules/policies/datasources/policy-indexer-response.schema';
import type { PolicyIndexerGuardPolicyKind } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import {
  type PolicyIndexerRows,
  PolicyIndexerRowsSchema,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

/**
 * Reads current policy state from the Policy Indexer.
 *
 * The indexer aggregates the `AllowanceModule` logs into
 * current-state rows, so this client fetches state, plus the guard's decoded
 * `RootConfigured` and `PolicyConfirmed` events for when a root was requested
 * and a policy changed: no payload decoding, no contract call.
 *
 * Reads are cached **per Safe** but fetched **in one request**.
 */
@Injectable()
export class PolicyIndexerApi {
  private readonly baseUri: string;
  private readonly apiKey: string | undefined;
  private readonly expirationTimeSeconds: number;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(NetworkService)
    private readonly networkService: INetworkService,
    @Inject(CacheService)
    private readonly cacheService: ICacheService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    private readonly httpErrorFactory: HttpErrorFactory,
  ) {
    this.baseUri = this.configurationService.getOrThrow<string>(
      'policies.indexer.baseUri',
    );
    this.apiKey = this.configurationService.get<string>(
      'policies.indexer.apiKey',
    );
    this.expirationTimeSeconds = this.configurationService.getOrThrow<number>(
      'expirationTimeInSeconds.policyIndexer',
    );
  }

  /**
   * Current policy state for {@link args.safes}.
   *
   * Looks up each Safe's cache first. Otherwise the Safes that missed are fetched from the indexer in
   * **one** request. Each Safe's policy state is cached under its own key, so
   * a later change to one Safe's policies invalidates only its entry.
   */
  public async getState(args: {
    safes: ReadonlyArray<SafeRef>;
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>;
  }): Promise<Raw<unknown>> {
    const cacheHits = await Promise.all(
      args.safes.map((safe) => this.cachedSlice(safe, args.guardPolicyKinds)),
    );
    const misses = args.safes.filter((_, index) => cacheHits[index] === null);

    if (misses.length === 0) {
      return rawify(
        this.mergePolicyIndexerRows(
          cacheHits.filter((hit): hit is PolicyIndexerRows => hit !== null),
        ),
      );
    }

    const fetchStartTimeMs = Date.now();
    const { rows, requestStartedAtMs } = await this.fetch(
      misses,
      args.guardPolicyKinds,
    );
    const policiesStates = await Promise.all(
      args.safes.map(async (safe, index) => {
        const hit = cacheHits[index];
        if (hit) {
          return hit;
        }

        const policiesState = this.filterPolicyIndexerRowsBySafe(rows, safe);
        await this.cache(
          safe,
          args.guardPolicyKinds,
          policiesState,
          requestStartedAtMs ?? fetchStartTimeMs,
        );
        return policiesState;
      }),
    );

    return rawify(this.mergePolicyIndexerRows(policiesStates));
  }

  /**
   * Forgets the policy state of one Safe, so the next read goes upstream.
   *
   * Called from the transaction hooks: every policy change is a Safe
   * transaction, and an allowance transfer moves `spent` without changing any
   * configuration at all.
   */
  public async clearState(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void> {
    await this.cacheService.deleteByKey(
      CacheRouter.getPolicyIndexerStateCacheKey(args),
    );
  }

  /**
   * One request for every Safe that missed the cache.
   */
  private async fetch(
    safes: ReadonlyArray<SafeRef>,
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>,
  ): Promise<{ rows: PolicyIndexerRows; requestStartedAtMs?: number }> {
    try {
      const { data, requestStartedAtMs } =
        await this.networkService.post<unknown>({
          url: `${this.baseUri}/v1/graphql`,
          data: {
            query: POLICY_INDEXER_STATE_QUERY,
            variables: toPolicyIndexerVariables(safes, guardPolicyKinds),
          },
          networkRequest: {
            // Envio Cloud ignores the header until API key auth is enabled.
            ...(this.apiKey && {
              headers: { Authorization: `Bearer ${this.apiKey}` },
            }),
            circuitBreaker: { key: CircuitBreakerKeys.getPolicyIndexerKey() },
          },
        });

      return {
        rows: this.withoutCutConfirmations(this.queried(data)),
        requestStartedAtMs,
      };
    } catch (error) {
      throw this.httpErrorFactory.from(error);
    }
  }

  /**
   * GraphQL reports a failed query as `errors` inside a `200`, so nothing below
   * this layer would notice one.
   *
   * The messages are logged rather than raised: an unreadable query is an
   * upstream fault, so the caller gets the funnel's generic error while the
   * detail that identifies the fault stays in the logs.
   */
  private queried(body: unknown): PolicyIndexerRows {
    const response = PolicyIndexerResponseSchema.parse(body);

    if (response.errors) {
      this.loggingService.error({
        message: 'Policy indexer query failed',
        errors: response.errors.map(
          (error) => error.message ?? 'unknown error',
        ),
      });
      throw new Error('Policy indexer query failed');
    }

    if (!response.data) {
      throw new Error('Policy indexer answered without data');
    }

    return response.data;
  }

  /**
   * Drops the policy confirmations of an answer that reached the row limit: with
   * the oldest ones missing, a policy would get a creation date that is too late.
   */
  private withoutCutConfirmations(rows: PolicyIndexerRows): PolicyIndexerRows {
    if (rows.PolicyConfirmation.length < POLICY_INDEXER_ROW_LIMIT) {
      return rows;
    }

    this.loggingService.warn({
      message: 'Policy confirmations reached the row limit, dates are unknown',
      rowLimit: POLICY_INDEXER_ROW_LIMIT,
    });
    return { ...rows, PolicyConfirmation: [] };
  }

  private async cachedSlice(
    safe: SafeRef,
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>,
  ): Promise<PolicyIndexerRows | null> {
    const cached = await this.cacheService.hGet(
      this.cacheDir(safe, guardPolicyKinds),
    );

    if (!cached) {
      return null;
    }

    const parsed = PolicyIndexerRowsSchema.safeParse(this.parseJson(cached));

    if (!parsed.success) {
      // A shape written by an older release. Treat it as a miss rather than
      // failing the read; the fresh answer overwrites it.
      this.loggingService.debug({
        message: 'Discarded an unreadable cached policy state',
        chainId: safe.chainId,
        safeAddress: safe.address,
      });
      return null;
    }

    return parsed.data;
  }

  /**
   * Caches one Safe's policy data, unless {@link clearState} ran while the fetch was
   * in flight.
   *
   * A transaction hook can clear this Safe between the request going out and
   * its response arriving. That response describes the Safe's policy state as it was *before* the
   * transaction, so writing it would undo the invalidation and serve the
   * pre-transaction state.
   */
  private async cache(
    safe: SafeRef,
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>,
    slice: PolicyIndexerRows,
    fetchStartTimeMs: number,
  ): Promise<void> {
    const invalidationTimeMs = await this.cacheService.getInvalidationTimeMs(
      this.cacheKey(safe),
    );

    if (invalidationTimeMs !== null && invalidationTimeMs >= fetchStartTimeMs) {
      this.loggingService.debug({
        message: 'Skipped caching Safe policy state',
        chainId: safe.chainId,
        safeAddress: safe.address,
      });
      return;
    }

    await this.cacheService.hSet(
      this.cacheDir(safe, guardPolicyKinds),
      JSON.stringify(slice),
      this.expirationTimeSeconds,
    );
  }

  private cacheDir(
    safe: SafeRef,
    guardPolicyKinds: ReadonlyArray<PolicyIndexerGuardPolicyKind>,
  ): ReturnType<typeof CacheRouter.getPolicyIndexerStateCacheDir> {
    return CacheRouter.getPolicyIndexerStateCacheDir({
      chainId: safe.chainId,
      safeAddress: safe.address,
      guardPolicyKinds,
    });
  }

  private cacheKey(safe: SafeRef): string {
    return CacheRouter.getPolicyIndexerStateCacheKey({
      chainId: safe.chainId,
      safeAddress: safe.address,
    });
  }

  private parseJson(value: string): unknown {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  /**
   * Reassembles slices into one response.
   *
   * `_meta` is deduplicated by chain, since every slice of a chain carries it.
   */
  private mergePolicyIndexerRows(
    slices: ReadonlyArray<PolicyIndexerRows>,
  ): PolicyIndexerRows {
    const merged: PolicyIndexerRows = {
      _meta: [],
      SafeAllowance: [],
      SafeDelegate: [],
      GuardPolicyBinding: [],
      AllowlistContract: [],
      ConfigurationRoot: [],
      RootRequest: [],
      PolicyConfirmation: [],
    };
    const chains = new Set<number>();

    for (const slice of slices) {
      for (const meta of slice._meta) {
        const location = RowLocationSchema.safeParse(meta);
        if (location.success && !chains.has(location.data.chainId)) {
          chains.add(location.data.chainId);
          merged._meta.push(meta);
        }
      }
      for (const field of ROW_FIELDS) {
        merged[field].push(...slice[field]);
      }
    }

    return merged;
  }

  /**
   * The row(s) of {@link response} belonging to {@link safe}.
   */
  private filterPolicyIndexerRowsBySafe(
    response: PolicyIndexerRows,
    safe: SafeRef,
  ): PolicyIndexerRows {
    const belongsToChain = (row: unknown): boolean => {
      const location = RowLocationSchema.safeParse(row);
      return location.success && String(location.data.chainId) === safe.chainId;
    };
    const belongsToSafe = (row: unknown): boolean => {
      const location = RowLocationSchema.safeParse(row);
      return (
        location.success &&
        String(location.data.chainId) === safe.chainId &&
        location.data.safe?.toLowerCase() === safe.address.toLowerCase()
      );
    };

    const slice: PolicyIndexerRows = {
      _meta: response._meta.filter(belongsToChain),
      SafeAllowance: [],
      SafeDelegate: [],
      GuardPolicyBinding: [],
      AllowlistContract: [],
      ConfigurationRoot: [],
      RootRequest: [],
      PolicyConfirmation: [],
    };

    for (const field of ROW_FIELDS) {
      slice[field] = response[field].filter(belongsToSafe);
    }

    return slice;
  }
}
