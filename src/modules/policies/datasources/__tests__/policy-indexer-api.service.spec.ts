// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import { PolicyIndexerApi } from '#/modules/policies/datasources/policy-indexer-api.service';
import {
  rawIndexerConfigurationRootBuilder,
  rawIndexerRootConfiguredBuilder,
  rawIndexerRootEventBuilder,
  rawIndexerRootRequestBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import type { RawIndexerMeta } from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import {
  rawIndexerMetaBuilder,
  rawPolicyIndexerResponse,
  rawPolicyIndexerRootEventsResponse,
} from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import {
  rawIndexerSafeAllowanceBuilder,
  rawIndexerSafeDelegateBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/safe-allowance.builder';
import type { PolicyIndexerGuardPolicyKind } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import type { Raw } from '#/validation/entities/raw.entity';
import { rawify } from '#/validation/entities/raw.entity';

const mockNetworkService = {
  post: vi.fn(),
} as MockedObject<INetworkService>;

const mockCacheService = {
  hGet: vi.fn(),
  hSet: vi.fn(),
  deleteByKey: vi.fn(),
  getInvalidationTimeMs: vi.fn(),
} as unknown as MockedObject<ICacheService>;

const mockLoggingService = {
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

const SEPOLIA = '11155111';
const POLYGON = '137';
const baseUri = 'https://indexer.example';
const expirationTimeSeconds = 60;

type RawPolicyIndexerStateOverrides = Parameters<
  typeof rawPolicyIndexerResponse
>[0];

function safeRef(chainId: string): SafeRef {
  return { chainId, address: getAddress(faker.finance.ethereumAddress()) };
}

/** The `_or` group the query carries for one chain's safes. */
function pairGroup(chainId: string, ...safes: Array<SafeRef>) {
  return {
    chainId: { _eq: Number(chainId) },
    safe: { _in: safes.map((safe) => safe.address) },
  };
}

const guardPolicyKinds: Array<PolicyIndexerGuardPolicyKind> = [
  'ERC20_TRANSFER',
  'COSIGNER',
];

/** A request whose filters are exactly {@link groups}, for every root field. */
function requestWith(groups: Array<ReturnType<typeof pairGroup>>): object {
  return expect.objectContaining({
    data: expect.objectContaining({
      variables: {
        allowances: groups,
        delegates: groups,
        guardPolicyBindings: groups,
        guardPolicyKinds: [...guardPolicyKinds],
        roots: groups,
        rootRequests: groups.map(({ safe }) => ({ safe })),
      },
    }),
  });
}

function cacheKey(safe: SafeRef): string {
  return `${safe.chainId}_policy_indexer_state_${safe.address}`;
}

/**
 * Where a read for {@link guardPolicyKinds} caches its slice: the kinds, sorted, are
 * the field, so a narrowed read cannot answer a wider one.
 */
function cacheDirOf(safe: SafeRef): CacheDir {
  return new CacheDir(cacheKey(safe), 'COSIGNER,ERC20_TRANSFER');
}

/** The indexing-progress row of one chain. */
function meta(chainId: string): RawIndexerMeta {
  return rawIndexerMetaBuilder().with('chainId', Number(chainId)).build();
}

/** A well-formed 200, carrying the state the indexer would have served. */
function mockIndexerState(rows?: RawPolicyIndexerStateOverrides): void {
  mockNetworkService.post.mockResolvedValue({
    status: 200,
    data: rawify({ data: rawPolicyIndexerResponse(rows) }),
  });
}

/** A 200 whose body carries GraphQL errors in place of data. */
function mockGraphQlErrors(...messages: Array<string>): void {
  mockNetworkService.post.mockResolvedValue({
    status: 200,
    data: rawify({ errors: messages.map((message) => ({ message })) }),
  });
}

describe('PolicyIndexerApi', () => {
  let target: PolicyIndexerApi;
  let fakeConfigurationService: FakeConfigurationService;

  function createTarget(): PolicyIndexerApi {
    return new PolicyIndexerApi(
      fakeConfigurationService,
      mockNetworkService,
      mockCacheService,
      mockLoggingService,
      new HttpErrorFactory(),
    );
  }

  beforeEach(() => {
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('policies.indexer.baseUri', baseUri);
    fakeConfigurationService.set(
      'expirationTimeInSeconds.policyIndexer',
      expirationTimeSeconds,
    );

    mockCacheService.hGet.mockResolvedValue(null);
    mockCacheService.getInvalidationTimeMs.mockResolvedValue(null);
    mockIndexerState();

    target = createTarget();
  });

  /** A read of one Sepolia Safe, for the cases that do not care which. */
  function readOneSafe(): Promise<Raw<unknown>> {
    return target.getState({ safes: [safeRef(SEPOLIA)], guardPolicyKinds });
  }

  describe('get policies request', () => {
    it('should post the state query to the GraphQL endpoint', async () => {
      await readOneSafe();

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${baseUri}/v1/graphql`,
          networkRequest: { circuitBreaker: { key: 'policy-indexer' } },
        }),
      );
    });

    it('should send the API key as a Bearer token when one is configured', async () => {
      const apiKey = faker.string.alphanumeric(32);
      fakeConfigurationService.set('policies.indexer.apiKey', apiKey);
      target = createTarget();

      await readOneSafe();

      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          networkRequest: {
            headers: { Authorization: `Bearer ${apiKey}` },
            circuitBreaker: { key: 'policy-indexer' },
          },
        }),
      );
    });

    it('should request every root field in one document', async () => {
      // One document serves both mechanisms, so one cached answer does too.
      await readOneSafe();

      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            query: expect.stringContaining('query PolicyIndexerState'),
          }),
        }),
      );
      for (const field of [
        '_meta',
        'SafeAllowance',
        'SafeDelegate',
        'GuardPolicyBinding',
        'ConfigurationRoot(',
        'RootRequest:',
      ]) {
        expect(mockNetworkService.post).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              query: expect.stringContaining(field),
            }),
          }),
        );
      }
    });

    it('should issue one request for many safes on many chains', async () => {
      const sepolia = safeRef(SEPOLIA);
      const polygon = safeRef(POLYGON);

      await target.getState({ safes: [sepolia, polygon], guardPolicyKinds });

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
    });

    it('should group the pairs per chain rather than crossing them', async () => {
      // A flat chainId/safe pair of `_in` filters is a cross-product: it would
      // return rows for a Safe on a chain it is not held on.
      const sepoliaOne = safeRef(SEPOLIA);
      const sepoliaTwo = safeRef(SEPOLIA);
      const polygon = safeRef(POLYGON);

      await target.getState({
        safes: [sepoliaOne, polygon, sepoliaTwo],
        guardPolicyKinds,
      });

      expect(mockNetworkService.post).toHaveBeenCalledWith(
        requestWith([
          pairGroup(SEPOLIA, sepoliaOne, sepoliaTwo),
          pairGroup(POLYGON, polygon),
        ]),
      );
    });

    it('should filter out guard policies and roots when no guard kinds are asked for', async () => {
      const safe = safeRef(SEPOLIA);

      await target.getState({ safes: [safe], guardPolicyKinds: [] });

      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: {
              allowances: [pairGroup(SEPOLIA, safe)],
              delegates: [pairGroup(SEPOLIA, safe)],
              guardPolicyBindings: [],
              guardPolicyKinds: [],
              roots: [],
              rootRequests: [],
            },
          }),
        }),
      );
    });
  });

  describe('failures', () => {
    it('should fail on a GraphQL errors body served with a 200', async () => {
      // The transport succeeded, so nothing below this layer would notice.
      mockGraphQlErrors('field "safe" not found');

      await expect(readOneSafe()).rejects.toThrow('Service unavailable');
    });

    it('should log the GraphQL messages, which the funnel does not carry', async () => {
      mockGraphQlErrors('field "safe" not found');

      await expect(readOneSafe()).rejects.toThrow('Service unavailable');
      expect(mockLoggingService.error).toHaveBeenCalledWith({
        message: 'Policy indexer query failed',
        errors: ['field "safe" not found'],
      });
    });

    it('should fail on a 200 that carries neither data nor errors', async () => {
      mockNetworkService.post.mockResolvedValue({
        status: 200,
        data: rawify({}),
      });

      await expect(readOneSafe()).rejects.toThrow('Service unavailable');
    });

    it('should propagate a network failure', async () => {
      mockNetworkService.post.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(readOneSafe()).rejects.toThrow('Service unavailable');
    });

    it('should not cache a failed read', async () => {
      mockNetworkService.post.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(readOneSafe()).rejects.toThrow('Service unavailable');
      expect(mockCacheService.hSet).not.toHaveBeenCalled();
    });
  });

  describe('caching', () => {
    it('should read a cached safe without calling indexer service', async () => {
      const slice = rawPolicyIndexerResponse({
        SafeDelegate: [rawIndexerSafeDelegateBuilder().build()],
      });
      mockCacheService.hGet.mockResolvedValue(JSON.stringify(slice));

      const result = await readOneSafe();

      expect(mockNetworkService.post).not.toHaveBeenCalled();
      expect(result).toStrictEqual(slice);
    });

    it('should fetch only the safes that missed, in one request', async () => {
      // The point of caching per Safe while fetching per set: a Space read of
      // ten Safes with nine cached fetches one.
      const cached = safeRef(SEPOLIA);
      const missed = safeRef(SEPOLIA);
      mockCacheService.hGet.mockImplementation((cacheDir: CacheDir) =>
        Promise.resolve(
          cacheDir.key === cacheKey(cached)
            ? JSON.stringify(rawPolicyIndexerResponse())
            : null,
        ),
      );

      await target.getState({ safes: [cached, missed], guardPolicyKinds });

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
      expect(mockNetworkService.post).toHaveBeenCalledWith(
        requestWith([pairGroup(SEPOLIA, missed)]),
      );
    });

    it('should cache each fetched safe under its own key, with the configured expiration', async () => {
      const sepolia = safeRef(SEPOLIA);
      const polygon = safeRef(POLYGON);

      await target.getState({ safes: [sepolia, polygon], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledTimes(2);
      for (const safe of [sepolia, polygon]) {
        expect(mockCacheService.hSet).toHaveBeenCalledWith(
          cacheDirOf(safe),
          expect.any(String),
          expirationTimeSeconds,
        );
      }
    });

    it('should not let a narrower read answer a wider one', async () => {
      // A read narrowed to some kinds is served rows of only those kinds, so
      // its slice would under-report a later read asking for more. The kinds
      // are part of the entry, not just of the query.
      const safe = safeRef(SEPOLIA);

      await target.getState({ safes: [safe], guardPolicyKinds: ['COSIGNER'] });
      await target.getState({ safes: [safe], guardPolicyKinds });

      expect(mockCacheService.hGet).toHaveBeenNthCalledWith(
        1,
        new CacheDir(cacheKey(safe), 'COSIGNER'),
      );
      expect(mockCacheService.hGet).toHaveBeenNthCalledWith(
        2,
        new CacheDir(cacheKey(safe), 'COSIGNER,ERC20_TRANSFER'),
      );
    });

    it('should ask for an entry by the set of kinds, not the order asked in', async () => {
      const safe = safeRef(SEPOLIA);

      await target.getState({
        safes: [safe],
        guardPolicyKinds: ['COSIGNER', 'ERC20_TRANSFER'],
      });
      await target.getState({
        safes: [safe],
        guardPolicyKinds: ['ERC20_TRANSFER', 'COSIGNER'],
      });

      expect(mockCacheService.hGet).toHaveBeenNthCalledWith(
        1,
        cacheDirOf(safe),
      );
      expect(mockCacheService.hGet).toHaveBeenNthCalledWith(
        2,
        cacheDirOf(safe),
      );
    });

    it('should give each safe only its own rows', async () => {
      // Cached per Safe, so a slice carrying another Safe's rows would keep
      // serving them after that Safe changed.
      const mine = safeRef(SEPOLIA);
      const other = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      const myRow = rawIndexerSafeAllowanceBuilder()
        .with('safe', mine.address)
        .build();
      mockIndexerState({
        _meta: [sepoliaMeta],
        SafeAllowance: [
          myRow,
          rawIndexerSafeAllowanceBuilder().with('safe', other.address).build(),
        ],
      });

      await target.getState({ safes: [mine, other], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDirOf(mine),
        JSON.stringify(
          rawPolicyIndexerResponse({
            _meta: [sepoliaMeta],
            SafeAllowance: [myRow],
          }),
        ),
        expirationTimeSeconds,
      );
    });

    it('should place a root request by the chain in its id', async () => {
      // Event rows carry no chainId, so the id is all that tells chains apart.
      const mine = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      const root = rawIndexerConfigurationRootBuilder()
        .with('safe', mine.address)
        .build();
      const myRequest = rawIndexerRootRequestBuilder(root).build();
      const otherChainRequest = {
        ...myRequest,
        id: myRequest.id.replace(/^\d+_/, '137_'),
      };
      mockIndexerState({
        _meta: [sepoliaMeta],
        RootRequest: [myRequest, otherChainRequest],
      });

      await target.getState({ safes: [mine], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDirOf(mine),
        JSON.stringify(
          rawPolicyIndexerResponse({
            _meta: [sepoliaMeta],
            RootRequest: [myRequest],
          }),
        ),
        expirationTimeSeconds,
      );
    });

    it('should cache a safe that holds no policies as an empty slice', async () => {
      // The negative cache: without it every read for an unconfigured Safe goes
      // upstream again.
      const safe = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      mockIndexerState({ _meta: [sepoliaMeta] });

      await target.getState({ safes: [safe], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDirOf(safe),
        JSON.stringify(rawPolicyIndexerResponse({ _meta: [sepoliaMeta] })),
        expirationTimeSeconds,
      );
    });

    it('should give a safe the indexing progress of its own chain only', async () => {
      const sepoliaMeta = meta(SEPOLIA);
      mockIndexerState({ _meta: [sepoliaMeta, meta(POLYGON)] });

      const result = await readOneSafe();

      expect(result).toStrictEqual(
        expect.objectContaining({ _meta: [sepoliaMeta] }),
      );
    });

    it('should report the progress of every chain it was asked about', async () => {
      const sepoliaMeta = meta(SEPOLIA);
      const polygonMeta = meta(POLYGON);
      mockIndexerState({ _meta: [sepoliaMeta, polygonMeta] });

      const result = await target.getState({
        guardPolicyKinds,
        safes: [safeRef(SEPOLIA), safeRef(POLYGON)],
      });

      expect(result).toStrictEqual(
        expect.objectContaining({ _meta: [sepoliaMeta, polygonMeta] }),
      );
    });

    it.each([
      [
        'an entry of an older shape',
        JSON.stringify({ shape: 'older release' }),
      ],
      ['malformed JSON', '{not json'],
    ])('should treat %s as a miss', async (_, cached) => {
      mockCacheService.hGet.mockResolvedValue(cached);

      await readOneSafe();

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
    });

    it('should not cache a safe cleared while its fetch was in flight', async () => {
      // The answer in flight predates the transaction that cleared the Safe;
      // writing it back would undo the invalidation for a full expiration
      // window.
      const safe = safeRef(SEPOLIA);
      mockCacheService.getInvalidationTimeMs.mockImplementation((key: string) =>
        Promise.resolve(key === cacheKey(safe) ? Date.now() : null),
      );

      await target.getState({ safes: [safe], guardPolicyKinds });

      expect(mockCacheService.hSet).not.toHaveBeenCalled();
    });

    it('should skip caching a shared response whose upstream fetch predates invalidation', async () => {
      const safe = safeRef(SEPOLIA);
      const rows = rawPolicyIndexerResponse({ _meta: [meta(SEPOLIA)] });
      const invalidatedAtMs = Date.now() - 1_000;
      mockCacheService.getInvalidationTimeMs.mockResolvedValue(invalidatedAtMs);
      mockNetworkService.post.mockResolvedValue({
        status: 200,
        data: rawify({ data: rows }),
        requestStartedAtMs: invalidatedAtMs - 1,
      });

      await expect(
        target.getState({ safes: [safe], guardPolicyKinds }),
      ).resolves.toStrictEqual(rows);
      expect(mockCacheService.getInvalidationTimeMs).toHaveBeenCalledWith(
        cacheKey(safe),
      );
      expect(mockCacheService.hSet).not.toHaveBeenCalled();
    });

    it('should serve the fetched state of a safe cleared mid-fetch', async () => {
      // Only the write is skipped: the caller still gets what was fetched.
      const safe = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      mockIndexerState({ _meta: [sepoliaMeta] });
      mockCacheService.getInvalidationTimeMs.mockResolvedValue(Date.now());

      const result = await target.getState({ safes: [safe], guardPolicyKinds });

      expect(result).toStrictEqual(
        rawPolicyIndexerResponse({ _meta: [sepoliaMeta] }),
      );
    });

    it('should cache a safe whose last invalidation predates the fetch', async () => {
      const safe = safeRef(SEPOLIA);
      mockCacheService.getInvalidationTimeMs.mockResolvedValue(
        Date.now() - faker.number.int({ min: 1000, max: 10_000 }),
      );

      await target.getState({ safes: [safe], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDirOf(safe),
        expect.any(String),
        expirationTimeSeconds,
      );
    });

    it('should cache the other safes of a request when one was cleared mid-fetch', async () => {
      // Each Safe carries its own marker, so a transaction on one does not
      // discard the rest of the batch.
      const cleared = safeRef(SEPOLIA);
      const untouched = safeRef(POLYGON);
      mockCacheService.getInvalidationTimeMs.mockImplementation((key: string) =>
        Promise.resolve(key === cacheKey(cleared) ? Date.now() : null),
      );

      await target.getState({ safes: [cleared, untouched], guardPolicyKinds });

      expect(mockCacheService.hSet).toHaveBeenCalledTimes(1);
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDirOf(untouched),
        expect.any(String),
        expirationTimeSeconds,
      );
    });

    it('should forget one safe on clearState', async () => {
      const safe = safeRef(SEPOLIA);

      await target.clearState({
        chainId: safe.chainId,
        safeAddress: safe.address,
      });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(cacheKey(safe));
    });
  });

  describe('getRootEvents', () => {
    type RootEventRows = Parameters<
      typeof rawPolicyIndexerRootEventsResponse
    >[0];

    function rootEventsCacheDirOf(safe: SafeRef): CacheDir {
      return new CacheDir(cacheKey(safe), 'root-events');
    }

    function mockRootEvents(rows?: RootEventRows): void {
      mockNetworkService.post.mockResolvedValue({
        status: 200,
        data: rawify({ data: rawPolicyIndexerRootEventsResponse(rows) }),
      });
    }

    /** A root of {@link safe} with one event of each kind. */
    function rootEventsOf(
      safe: SafeRef,
    ): Required<Omit<NonNullable<RootEventRows>, '_meta'>> {
      const root = rawIndexerConfigurationRootBuilder()
        .with('chainId', Number(safe.chainId))
        .with('safe', safe.address)
        .build();
      return {
        ConfigurationRoot: [root],
        RootConfigured: [rawIndexerRootConfiguredBuilder(root).build()],
        RootApplied: [rawIndexerRootEventBuilder(root).build()],
        RootInvalidated: [rawIndexerRootEventBuilder(root).build()],
      };
    }

    beforeEach(() => {
      mockRootEvents();
    });

    it('should post the root events query to the GraphQL endpoint', async () => {
      await target.getRootEvents({ safes: [safeRef(SEPOLIA)] });

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${baseUri}/v1/graphql`,
          networkRequest: { circuitBreaker: { key: 'policy-indexer' } },
        }),
      );
      for (const field of [
        'query PolicyIndexerRootEvents',
        '_meta',
        'ConfigurationRoot(',
        'RootConfigured: SafePolicyGuard_RootConfigured(',
        'RootApplied: SafePolicyGuard_RootApplied(',
        'RootInvalidated: SafePolicyGuard_RootInvalidated(',
        'transactionHash',
      ]) {
        expect(mockNetworkService.post).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              query: expect.stringContaining(field),
            }),
          }),
        );
      }
    });

    it('should filter roots per chain and events per Safe, in one request', async () => {
      const sepoliaOne = safeRef(SEPOLIA);
      const sepoliaTwo = safeRef(SEPOLIA);
      const polygon = safeRef(POLYGON);
      const groups = [
        pairGroup(SEPOLIA, sepoliaOne, sepoliaTwo),
        pairGroup(POLYGON, polygon),
      ];
      const events = groups.map(({ safe }) => ({ safe }));

      await target.getRootEvents({ safes: [sepoliaOne, polygon, sepoliaTwo] });

      expect(mockNetworkService.post).toHaveBeenCalledTimes(1);
      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: {
              roots: groups,
              configured: events,
              applied: events,
              invalidated: events,
            },
          }),
        }),
      );
    });

    it('should read a cached safe without calling indexer service', async () => {
      const safe = safeRef(SEPOLIA);
      const slice = rawPolicyIndexerRootEventsResponse({
        _meta: [meta(SEPOLIA)],
        ...rootEventsOf(safe),
      });
      mockCacheService.hGet.mockResolvedValue(JSON.stringify(slice));

      const result = await target.getRootEvents({ safes: [safe] });

      expect(mockCacheService.hGet).toHaveBeenCalledWith(
        rootEventsCacheDirOf(safe),
      );
      expect(mockNetworkService.post).not.toHaveBeenCalled();
      expect(result).toStrictEqual(slice);
    });

    it('should fetch only the safes that missed', async () => {
      const cached = safeRef(SEPOLIA);
      const missed = safeRef(POLYGON);
      mockCacheService.hGet.mockImplementation((cacheDir: CacheDir) =>
        Promise.resolve(
          cacheDir.key === cacheKey(cached)
            ? JSON.stringify(rawPolicyIndexerRootEventsResponse())
            : null,
        ),
      );

      await target.getRootEvents({ safes: [cached, missed] });

      expect(mockNetworkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: {
              roots: [pairGroup(POLYGON, missed)],
              configured: [{ safe: { _in: [missed.address] } }],
              applied: [{ safe: { _in: [missed.address] } }],
              invalidated: [{ safe: { _in: [missed.address] } }],
            },
          }),
        }),
      );
      expect(mockCacheService.hSet).toHaveBeenCalledTimes(1);
    });

    it("should cache each safe's own slice under the root events field", async () => {
      // Event rows are placed by the chain in their id: a same-address Safe on
      // another chain must not land in this slice.
      const mine = safeRef(SEPOLIA);
      const other = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      const myEvents = rootEventsOf(mine);
      const otherChainApplied = rawIndexerRootEventBuilder(
        rawIndexerConfigurationRootBuilder()
          .with('chainId', Number(POLYGON))
          .with('safe', mine.address)
          .build(),
      ).build();
      const otherEvents = rootEventsOf(other);
      mockRootEvents({
        _meta: [sepoliaMeta],
        ConfigurationRoot: [
          ...myEvents.ConfigurationRoot,
          ...otherEvents.ConfigurationRoot,
        ],
        RootConfigured: [
          ...otherEvents.RootConfigured,
          ...myEvents.RootConfigured,
        ],
        RootApplied: [
          ...myEvents.RootApplied,
          otherChainApplied,
          ...otherEvents.RootApplied,
        ],
        RootInvalidated: [
          ...otherEvents.RootInvalidated,
          ...myEvents.RootInvalidated,
        ],
      });

      await target.getRootEvents({ safes: [mine, other] });

      expect(mockCacheService.hSet).toHaveBeenCalledTimes(2);
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        rootEventsCacheDirOf(mine),
        JSON.stringify(
          rawPolicyIndexerRootEventsResponse({
            _meta: [sepoliaMeta],
            ...myEvents,
          }),
        ),
        expirationTimeSeconds,
      );
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        rootEventsCacheDirOf(other),
        JSON.stringify(
          rawPolicyIndexerRootEventsResponse({
            _meta: [sepoliaMeta],
            ...otherEvents,
          }),
        ),
        expirationTimeSeconds,
      );
    });

    it('should merge the slices of several safes on several chains', async () => {
      const cached = safeRef(SEPOLIA);
      const sepolia = safeRef(SEPOLIA);
      const polygon = safeRef(POLYGON);
      const sepoliaMeta = meta(SEPOLIA);
      const polygonMeta = meta(POLYGON);
      const cachedEvents = rootEventsOf(cached);
      const sepoliaEvents = rootEventsOf(sepolia);
      const polygonEvents = rootEventsOf(polygon);
      mockCacheService.hGet.mockImplementation((cacheDir: CacheDir) =>
        Promise.resolve(
          cacheDir.key === cacheKey(cached)
            ? JSON.stringify(
                rawPolicyIndexerRootEventsResponse({
                  _meta: [sepoliaMeta],
                  ...cachedEvents,
                }),
              )
            : null,
        ),
      );
      mockRootEvents({
        _meta: [sepoliaMeta, polygonMeta],
        ConfigurationRoot: [
          ...sepoliaEvents.ConfigurationRoot,
          ...polygonEvents.ConfigurationRoot,
        ],
        RootConfigured: [
          ...sepoliaEvents.RootConfigured,
          ...polygonEvents.RootConfigured,
        ],
        RootApplied: [
          ...sepoliaEvents.RootApplied,
          ...polygonEvents.RootApplied,
        ],
        RootInvalidated: [
          ...sepoliaEvents.RootInvalidated,
          ...polygonEvents.RootInvalidated,
        ],
      });

      const result = await target.getRootEvents({
        safes: [cached, sepolia, polygon],
      });

      const all = [cachedEvents, sepoliaEvents, polygonEvents];
      expect(result).toStrictEqual(
        rawPolicyIndexerRootEventsResponse({
          _meta: [sepoliaMeta, polygonMeta],
          ConfigurationRoot: all.flatMap((rows) => rows.ConfigurationRoot),
          RootConfigured: all.flatMap((rows) => rows.RootConfigured),
          RootApplied: all.flatMap((rows) => rows.RootApplied),
          RootInvalidated: all.flatMap((rows) => rows.RootInvalidated),
        }),
      );
    });

    it('should keep the lowest progress of a chain read from several slices', async () => {
      const ahead = safeRef(SEPOLIA);
      const behind = safeRef(SEPOLIA);
      const progressBlock = faker.number.int({ min: 1_000, max: 1_000_000 });
      const aheadMeta = rawIndexerMetaBuilder()
        .with('chainId', Number(SEPOLIA))
        .with('progressBlock', progressBlock + 1)
        .build();
      const behindMeta = rawIndexerMetaBuilder()
        .with('chainId', Number(SEPOLIA))
        .with('progressBlock', progressBlock)
        .build();
      const sliceByKey = new Map([
        [cacheKey(ahead), aheadMeta],
        [cacheKey(behind), behindMeta],
      ]);
      mockCacheService.hGet.mockImplementation((cacheDir: CacheDir) => {
        const sliceMeta = sliceByKey.get(cacheDir.key);
        return Promise.resolve(
          sliceMeta
            ? JSON.stringify(
                rawPolicyIndexerRootEventsResponse({ _meta: [sliceMeta] }),
              )
            : null,
        );
      });

      const result = await target.getRootEvents({ safes: [ahead, behind] });

      expect(mockNetworkService.post).not.toHaveBeenCalled();
      expect(result).toStrictEqual(
        rawPolicyIndexerRootEventsResponse({ _meta: [behindMeta] }),
      );
    });

    it('should cache a safe without root events as an empty slice', async () => {
      const safe = safeRef(SEPOLIA);
      const sepoliaMeta = meta(SEPOLIA);
      mockRootEvents({ _meta: [sepoliaMeta] });

      await target.getRootEvents({ safes: [safe] });

      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        rootEventsCacheDirOf(safe),
        JSON.stringify(
          rawPolicyIndexerRootEventsResponse({ _meta: [sepoliaMeta] }),
        ),
        expirationTimeSeconds,
      );
    });

    it('should not cache a safe cleared while its fetch was in flight', async () => {
      const safe = safeRef(SEPOLIA);
      mockCacheService.getInvalidationTimeMs.mockImplementation((key: string) =>
        Promise.resolve(key === cacheKey(safe) ? Date.now() : null),
      );

      await target.getRootEvents({ safes: [safe] });

      expect(mockCacheService.hSet).not.toHaveBeenCalled();
    });

    it('should fail on a GraphQL errors body served with a 200', async () => {
      mockGraphQlErrors('field "RootApplied" not found');

      await expect(
        target.getRootEvents({ safes: [safeRef(SEPOLIA)] }),
      ).rejects.toThrow('Service unavailable');
      expect(mockCacheService.hSet).not.toHaveBeenCalled();
    });

    it('should forget the root events of a safe on clearState', async () => {
      // The hooks call clearState on EXECUTED_MULTISIG_TRANSACTION
      // (hooks.repository.spec.ts), so this is what drops the root events then.
      const safe = safeRef(SEPOLIA);
      await target.getRootEvents({ safes: [safe] });

      await target.clearState({
        chainId: safe.chainId,
        safeAddress: safe.address,
      });

      expect(mockCacheService.deleteByKey).toHaveBeenCalledWith(
        CacheRouter.getPolicyIndexerRootEventsCacheDir({
          chainId: safe.chainId,
          safeAddress: safe.address,
        }).key,
      );
    });
  });
});
