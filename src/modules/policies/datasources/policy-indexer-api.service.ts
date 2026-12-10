// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import type { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { type CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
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
  POLICY_INDEXER_ROOT_EVENTS_QUERY,
  POLICY_INDEXER_STATE_QUERY,
  toPolicyIndexerRootEventsVariables,
  toPolicyIndexerVariables,
} from '#/modules/policies/datasources/policy-indexer.query';
import {
  MetaProgressSchema,
  policyIndexerResponseSchema,
  ROOT_EVENT_ROW_FIELDS,
  ROW_FIELDS,
  RowLocationSchema,
} from '#/modules/policies/datasources/policy-indexer-response.schema';
import {
  type PolicyIndexerGuardPolicyKind,
  PolicyIndexerRootEventRowsSchema,
  PolicyIndexerRowsSchema,
} from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

type IndexerRows = { _meta: Array<unknown> } & Record<string, Array<unknown>>;

/** One cached read: its query, its rows and where each Safe's slice is cached. */
type IndexerRead<T extends IndexerRows> = {
  safes: ReadonlyArray<SafeRef>;
  query: string;
  variables: (safes: ReadonlyArray<SafeRef>) => unknown;
  schema: z.ZodType<T>;
  fields: ReadonlyArray<Exclude<keyof T, '_meta'> & string>;
  cacheDir: (safe: SafeRef) => CacheDir;
};

/**
 * Reads current policy state from the Policy Indexer.
 *
 * The indexer aggregates the `AllowanceModule` logs into
 * current-state rows, so this client fetches state, plus the guard's decoded
 * `RootConfigured` events for when a root was requested: no log replay, no
 * payload decoding, no contract call.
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
    return rawify(
      await this.read({
        safes: args.safes,
        query: POLICY_INDEXER_STATE_QUERY,
        variables: (misses) =>
          toPolicyIndexerVariables(misses, args.guardPolicyKinds),
        schema: PolicyIndexerRowsSchema,
        fields: ROW_FIELDS,
        cacheDir: (safe) =>
          CacheRouter.getPolicyIndexerStateCacheDir({
            chainId: safe.chainId,
            safeAddress: safe.address,
            guardPolicyKinds: args.guardPolicyKinds,
          }),
      }),
    );
  }

  /**
   * Every request, apply and invalidation of a root on {@link args.safes},
   * cached and fetched like {@link getState}, under the same per-Safe key.
   */
  public async getRootEvents(args: {
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Raw<unknown>> {
    return rawify(
      await this.read({
        safes: args.safes,
        query: POLICY_INDEXER_ROOT_EVENTS_QUERY,
        variables: toPolicyIndexerRootEventsVariables,
        schema: PolicyIndexerRootEventRowsSchema,
        fields: ROOT_EVENT_ROW_FIELDS,
        cacheDir: (safe) =>
          CacheRouter.getPolicyIndexerRootEventsCacheDir({
            chainId: safe.chainId,
            safeAddress: safe.address,
          }),
      }),
    );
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

  private async read<T extends IndexerRows>(spec: IndexerRead<T>): Promise<T> {
    const cacheHits: Array<T | null> = await Promise.all(
      spec.safes.map((safe) => this.cachedSlice<T>(spec, safe)),
    );
    const misses = spec.safes.filter((_, index) => cacheHits[index] === null);

    if (misses.length === 0) {
      return this.merge<T>(
        spec,
        cacheHits.filter((hit): hit is T => hit !== null),
      );
    }

    const fetchStartTimeMs = Date.now();
    const { rows, requestStartedAtMs } = await this.fetch<T>(spec, misses);
    const slices = await Promise.all(
      spec.safes.map(async (safe, index) => {
        const hit = cacheHits[index];
        if (hit) {
          return hit;
        }

        const slice = this.sliceOf<T>(spec, rows, safe);
        await this.cache(
          spec,
          safe,
          slice,
          requestStartedAtMs ?? fetchStartTimeMs,
        );
        return slice;
      }),
    );

    return this.merge<T>(spec, slices);
  }

  /**
   * One request for every Safe that missed the cache.
   */
  private async fetch<T extends IndexerRows>(
    spec: IndexerRead<T>,
    safes: ReadonlyArray<SafeRef>,
  ): Promise<{ rows: T; requestStartedAtMs?: number }> {
    try {
      const { data, requestStartedAtMs } =
        await this.networkService.post<unknown>({
          url: `${this.baseUri}/v1/graphql`,
          data: {
            query: spec.query,
            variables: spec.variables(safes),
          },
          networkRequest: {
            // Envio Cloud ignores the header until API key auth is enabled.
            ...(this.apiKey && {
              headers: { Authorization: `Bearer ${this.apiKey}` },
            }),
            circuitBreaker: { key: CircuitBreakerKeys.getPolicyIndexerKey() },
          },
        });

      return { rows: this.queried(spec, data), requestStartedAtMs };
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
  private queried<T extends IndexerRows>(
    spec: IndexerRead<T>,
    body: unknown,
  ): T {
    const response = policyIndexerResponseSchema(spec.schema).parse(body);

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

  private async cachedSlice<T extends IndexerRows>(
    spec: IndexerRead<T>,
    safe: SafeRef,
  ): Promise<T | null> {
    const cached = await this.cacheService.hGet(spec.cacheDir(safe));

    if (!cached) {
      return null;
    }

    const parsed = spec.schema.safeParse(this.parseJson(cached));

    if (!parsed.success) {
      // A shape written by an older release. Treat it as a miss rather than
      // failing the read; the fresh answer overwrites it.
      this.loggingService.debug({
        message: 'Discarded an unreadable cached policy indexer slice',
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
  private async cache<T extends IndexerRows>(
    spec: IndexerRead<T>,
    safe: SafeRef,
    slice: T,
    fetchStartTimeMs: number,
  ): Promise<void> {
    const invalidationTimeMs = await this.cacheService.getInvalidationTimeMs(
      this.cacheKey(safe),
    );

    if (invalidationTimeMs !== null && invalidationTimeMs >= fetchStartTimeMs) {
      this.loggingService.debug({
        message: 'Skipped caching a policy indexer slice',
        chainId: safe.chainId,
        safeAddress: safe.address,
      });
      return;
    }

    await this.cacheService.hSet(
      spec.cacheDir(safe),
      JSON.stringify(slice),
      this.expirationTimeSeconds,
    );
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
   * `_meta` is deduplicated by chain. Slices are cached at different times, so
   * the least progress of a chain is kept: a later one would claim blocks that
   * an older slice's rows were not read up to.
   */
  private merge<T extends IndexerRows>(
    spec: IndexerRead<T>,
    slices: ReadonlyArray<T>,
  ): T {
    const merged = this.emptyRows(spec);
    const metaByChain = new Map<number, { row: unknown; progress: number }>();

    for (const slice of slices) {
      for (const meta of slice._meta) {
        const progress = MetaProgressSchema.safeParse(meta);
        if (!progress.success) {
          continue;
        }
        const kept = metaByChain.get(progress.data.chainId);
        if (!kept || progress.data.progressBlock < kept.progress) {
          metaByChain.set(progress.data.chainId, {
            row: meta,
            progress: progress.data.progressBlock,
          });
        }
      }
      for (const field of spec.fields) {
        merged[field].push(...slice[field]);
      }
    }
    merged._meta.push(...[...metaByChain.values()].map(({ row }) => row));

    return merged;
  }

  /**
   * The row(s) of {@link response} belonging to {@link safe}.
   */
  private sliceOf<T extends IndexerRows>(
    spec: IndexerRead<T>,
    response: T,
    safe: SafeRef,
  ): T {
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

    const slice = this.emptyRows(spec);
    slice._meta.push(...response._meta.filter(belongsToChain));
    for (const field of spec.fields) {
      slice[field].push(...response[field].filter(belongsToSafe));
    }

    return slice;
  }

  private emptyRows<T extends IndexerRows>(spec: IndexerRead<T>): T {
    return spec.schema.parse(
      Object.fromEntries(['_meta', ...spec.fields].map((field) => [field, []])),
    );
  }
}
