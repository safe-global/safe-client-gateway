// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { INDEX_KEY_LENGTH } from '#/datasources/kms/encryption.constants';
import type { IKmsService } from '#/datasources/kms/kms.service.interface';
import { KmsEncryptionService } from '#/datasources/kms/kms-encryption.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { nativeCurrencyBuilder } from '#/modules/chains/domain/entities/__tests__/native.currency.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import { SpaceMonthEndBalance } from '#/modules/month-end-balances/datasources/entities/space-month-end-balance.entity.db';
import { MonthEndCaptureService } from '#/modules/month-end-balances/domain/capture/month-end-capture.service';
import {
  type MonthEndBalance,
  MonthEndBalanceState,
  MonthEndFetchError,
  MonthEndSafeSource,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { MonthEndCapturePendingError } from '#/modules/month-end-balances/domain/errors/month-end-capture-pending.error';
import { MonthEndSafeFetcher } from '#/modules/month-end-balances/domain/fetching/month-end-safe-fetcher';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import {
  getPeriodEndBefore,
  getPreviousPeriodEnd,
} from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { MonthEndBalancesRepository } from '#/modules/month-end-balances/domain/month-end-balances.repository';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import type { Portfolio } from '#/modules/portfolio/domain/entities/portfolio.entity';
import { PortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository';
import type { IPortfolioApi } from '#/modules/portfolio/interfaces/portfolio-api.interface';
import type { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import { DEFAULT_SPACE_CURRENCY } from '#/modules/spaces/domain/entities/space-settings.entity';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { ZerionCacheService } from '#/modules/zerion/datasources/zerion-cache.service';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';
import { rawify } from '#/validation/entities/raw.entity';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

/** KMS doubled at the AWS boundary; the envelope encryption is real. */
const identityKms: IKmsService = {
  generateDataKey: () =>
    Promise.resolve({
      plaintextKey: Buffer.alloc(INDEX_KEY_LENGTH, 7),
      wrappedKey: Buffer.alloc(INDEX_KEY_LENGTH, 7),
    }),
  encrypt: (args) => Promise.resolve(Buffer.from(args.plaintext)),
  decrypt: (args) => Promise.resolve(Buffer.from(args.ciphertext)),
};

type FakeSafe = { chainId: string; address: Address };

/**
 * The capture against a real Postgres and the real portfolio path, with fakes
 * at the provider boundary: Zerion (IPortfolioApi), the Transaction Service
 * and the chain config.
 */
describe('MonthEndCaptureService', () => {
  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testConfiguration = configuration();
  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [SpaceMonthEndBalance],
  });
  let postgresDatabaseService: PostgresDatabaseService;
  let monthEndBalancesRepository: MonthEndBalancesRepository;
  let service: MonthEndCaptureService;
  let fetcher: MonthEndSafeFetcher;
  let portfolioRepository: PortfolioRepository;
  let fetcherConfig: FakeConfigurationService;
  let chainsRepository: MockedObject<IChainsRepository>;
  const [euro, swissFranc, pound, dollar] = faker.helpers.uniqueArray(
    () => faker.finance.currencyCode(),
    4,
  );

  const zerionChain = mainnet();
  const txServiceChain = mainnet();
  const testnet = chainBuilder().with('isTestnet', true).build();
  const chains = new Map(
    [zerionChain, txServiceChain, testnet].map((chain) => [
      chain.chainId,
      chain,
    ]),
  );
  // A chain that the config service does not list, as after its removal.
  const unlistedChain = mainnet();

  // Per test: who is subscribed, their settings, Safes, and which fetches fail.
  let subscribedSpaceIds: Array<number>;
  let currencies: Map<number, string>;
  let safesBySpace: Map<number, Array<FakeSafe>>;
  let failingAddresses: Set<Address>;
  let portfolioCalls: Array<{ address: Address; fiatCode: string }>;

  const portfolioApi: IPortfolioApi = {
    getPortfolio: (args) => {
      portfolioCalls.push({ address: args.address, fiatCode: args.fiatCode });
      if (failingAddresses.has(args.address)) {
        return Promise.reject(new DataSourceError('Too many requests', 429));
      }
      return Promise.resolve(rawify(portfolioOf(args.address)));
    },
  };

  const balancesRepository = {
    getBalances: vi
      .fn()
      .mockImplementation(({ safeAddress }: { safeAddress: Address }) => {
        if (failingAddresses.has(safeAddress)) {
          return Promise.reject(new DataSourceError('Bad gateway', 502));
        }
        return Promise.resolve([
          balanceBuilder()
            .with('tokenAddress', null)
            .with('token', null)
            .with('balance', (10n ** 18n).toString())
            .with('fiatConversion', '2')
            .with('fiatBalance', '2')
            .build(),
        ]);
      }),
  } as MockedObject<IBalancesRepository>;

  function mainnet(): Chain {
    return chainBuilder()
      .with('isTestnet', false)
      .with(
        'nativeCurrency',
        nativeCurrencyBuilder().with('decimals', 18).build(),
      )
      .build();
  }

  /** One trusted token worth 10.5 on the Zerion chain. */
  function portfolioOf(address: Address): Portfolio {
    const token = tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder()
          .with('chainId', zerionChain.chainId)
          .with('address', address)
          .with('decimals', 6)
          .with('trusted', true)
          .build(),
      )
      .with('balance', '10500000')
      .with('price', '1')
      .with('balanceFiat', '10.5')
      .build();
    return {
      totalBalanceFiat: '10.5',
      totalTokenBalanceFiat: '10.5',
      totalPositionsBalanceFiat: '0',
      tokenBalances: [token],
      positionBalances: [],
    };
  }

  beforeAll(async () => {
    const adminDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    await adminDataSource.initialize();
    await adminDataSource.query(`CREATE DATABASE ${testDatabaseName}`);
    await adminDataSource.destroy();

    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();
    const migratorConfig = {
      getOrThrow: vi
        .fn()
        .mockImplementation((key: string) =>
          key === 'db.migrator.numberOfRetries'
            ? testConfiguration.db.migrator.numberOfRetries
            : testConfiguration.db.migrator.retryAfterMs,
        ),
    } as MockedObject<ConfigService>;
    await new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      migratorConfig,
    ).migrate();

    const config = new FakeConfigurationService();
    config.set('encryption.enabled', true);
    config.set('portfolio.cache.ttlSeconds', 60);
    config.set('portfolio.cache.afterTransactionTtlSeconds', 60);
    config.set(
      'portfolio.filters.dustThresholds',
      Object.fromEntries(
        [euro, swissFranc, pound, dollar, DEFAULT_SPACE_CURRENCY].map(
          (code) => [code, 0.001],
        ),
      ),
    );
    config.set('monthEndCapture.zerionRequestsPerSecond', 1_000);
    config.set('features.zerion', true);

    monthEndBalancesRepository = new MonthEndBalancesRepository(
      postgresDatabaseService,
      new SpaceEncryptionService(new KmsEncryptionService(config, identityKms)),
    );
    const cacheService = new FakeCacheService();
    portfolioRepository = new PortfolioRepository(
      portfolioApi,
      cacheService,
      config,
      new ZerionCacheService(cacheService, mockLoggingService, config),
    );
    chainsRepository = {
      getChain: vi.fn((chainId: string) => {
        const chain = chains.get(chainId);
        if (chain) {
          return Promise.resolve(chain);
        }
        return Promise.reject(
          chainId === unlistedChain.chainId
            ? new DataSourceError(faker.lorem.sentence(), 404)
            : new Error(`No chain ${chainId}`),
        );
      }),
    } as MockedObject<IChainsRepository>;
    const zerionRepository: IZerionRepository = {
      getChainIdToNetworkMapping: () =>
        Promise.resolve({ [zerionChain.chainId]: faker.word.noun() }),
    };
    fetcherConfig = config;
    fetcher = createFetcher(zerionRepository);
    service = createService(fetcher);
  });

  function createFetcher(
    zerionRepository: IZerionRepository,
  ): MonthEndSafeFetcher {
    return new MonthEndSafeFetcher(
      chainsRepository,
      portfolioRepository,
      balancesRepository,
      mockLoggingService,
      zerionRepository,
      fetcherConfig,
    );
  }

  function createService(
    safeFetcher: MonthEndSafeFetcher,
  ): MonthEndCaptureService {
    return new MonthEndCaptureService(
      {
        findSpaceIdsWithActiveSubscription: vi.fn(() =>
          Promise.resolve(subscribedSpaceIds),
        ),
      } as MockedObject<ISubscriptionsRepository>,
      new MonthEndWorkspaceSafes(
        {
          findSettingsById: vi.fn((id: number) =>
            Promise.resolve({
              currency: currencies.get(id) ?? DEFAULT_SPACE_CURRENCY,
            }),
          ),
        } as MockedObject<ISpacesRepository>,
        {
          findBySpaceId: vi.fn((id: number) =>
            Promise.resolve(safesBySpace.get(id) ?? []),
          ),
        } as MockedObject<ISpaceSafesRepository>,
        {
          findAllBySpaceId: vi.fn().mockResolvedValue([]),
        } as MockedObject<IAddressBookItemsRepository>,
        chainsRepository,
        mockLoggingService,
      ),
      monthEndBalancesRepository,
      safeFetcher,
      mockLoggingService,
    );
  }

  beforeEach(() => {
    subscribedSpaceIds = [];
    currencies = new Map();
    safesBySpace = new Map();
    failingAddresses = new Set();
    portfolioCalls = [];
  });

  afterEach(async () => {
    await dataSource.query('DELETE FROM spaces');
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  async function insertSpace(): Promise<number> {
    const [row] = await dataSource.query(
      'INSERT INTO spaces (name, status) VALUES ($1, 1) RETURNING id',
      [faker.word.noun()],
    );
    return row.id;
  }

  function safeOn(chain: Chain): FakeSafe {
    return {
      chainId: chain.chainId,
      address: getAddress(faker.finance.ethereumAddress()),
    };
  }

  const nextPeriodEnd = getPeriodEndBefore(faker.date.past());
  const periodEnd = getPreviousPeriodEnd(nextPeriodEnd);

  function attempt(
    options: { periodEnd?: string; isFinalAttempt?: boolean } = {},
  ): { periodEnd: string; isFinalAttempt: boolean } {
    return {
      periodEnd: options.periodEnd ?? periodEnd,
      isFinalAttempt: options.isFinalAttempt ?? false,
    };
  }

  const finalAttempt = attempt({ isFinalAttempt: true });

  async function rowOf(spaceId: number): Promise<MonthEndBalance | null> {
    return await monthEndBalancesRepository.findBySpaceIdAndPeriod({
      spaceId,
      periodEnd,
    });
  }

  it('captures, retries and on the final attempt closes the month end of each subscribed Workspace', async () => {
    const [retried, failing] = await Promise.all([
      insertSpace(),
      insertSpace(),
    ]);
    const onZerion = safeOn(zerionChain);
    const flaky = safeOn(zerionChain);
    const onTxService = safeOn(txServiceChain);
    const broken = safeOn(zerionChain);
    subscribedSpaceIds = [retried, failing];
    currencies.set(retried, euro);
    safesBySpace.set(retried, [onZerion, flaky, onTxService, safeOn(testnet)]);
    safesBySpace.set(failing, [broken]);
    failingAddresses = new Set([flaky.address, broken.address]);

    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    expect(mockLoggingService.info).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: LogType.MonthEndCaptureRun,
        periodEnd,
        workspaces: 2,
        rowsCreated: 2,
        rowsOpen: 2,
        safesUnavailable: 2,
        rateLimitedResponses: 4,
      }),
    );
    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    failingAddresses.delete(flaky.address);
    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    const close = await service.run(finalAttempt);

    expect(close).toMatchObject({
      rowsCreated: 0,
      rowsOpen: 0,
      rowsIncomplete: 1,
    });
    const retriedRow = await rowOf(retried);
    expect(retriedRow).toMatchObject({
      state: MonthEndBalanceState.Complete,
      fiatCode: euro,
      payload: { total: '23', safeCount: 3 },
    });
    expect(
      retriedRow?.payload.safes.map((safe) => [safe.address, safe.status]),
    ).toEqual([
      [onZerion.address, MonthEndSafeStatus.Fetched],
      [flaky.address, MonthEndSafeStatus.Fetched],
      [onTxService.address, MonthEndSafeStatus.Fetched],
    ]);
    expect(retriedRow?.payload.safes[2]).toMatchObject({
      source: MonthEndSafeSource.TxService,
      total: '2',
    });
    expect(await rowOf(failing)).toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      payload: {
        total: '0',
        safes: [
          {
            address: broken.address,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndFetchError.RateLimited,
          },
        ],
      },
    });
  });

  it('asks Zerion for fresh data in the Workspace currency', async () => {
    const spaceId = await insertSpace();
    const safe = safeOn(zerionChain);
    subscribedSpaceIds = [spaceId];
    currencies.set(spaceId, swissFranc);
    safesBySpace.set(spaceId, [safe]);
    // A cached response from before 00:00 must not serve the capture.
    await service.run(attempt());
    await dataSource.query('DELETE FROM spaces');
    const nextSpaceId = await insertSpace();
    subscribedSpaceIds = [nextSpaceId];
    currencies.set(nextSpaceId, swissFranc);
    safesBySpace.set(nextSpaceId, [safe]);

    await service.run(attempt());

    expect(portfolioCalls).toEqual([
      { address: safe.address, fiatCode: swissFranc },
      { address: safe.address, fiatCode: swissFranc },
    ]);
  });

  it('fetches a Safe in two Workspaces once per run and currency', async () => {
    const [euroSpace, alsoEuroSpace, dollarSpace] = await Promise.all([
      insertSpace(),
      insertSpace(),
      insertSpace(),
    ]);
    const shared = safeOn(zerionChain);
    subscribedSpaceIds = [euroSpace, alsoEuroSpace, dollarSpace];
    currencies.set(euroSpace, euro);
    currencies.set(alsoEuroSpace, euro);
    currencies.set(dollarSpace, dollar);
    for (const spaceId of subscribedSpaceIds) {
      safesBySpace.set(spaceId, [shared]);
    }

    const report = await service.run(attempt());

    expect(report).toMatchObject({ rowsComplete: 3, rowsOpen: 0 });
    // Rows are created concurrently, so they are fetched in no fixed order.
    expect(portfolioCalls).toHaveLength(2);
    expect(portfolioCalls).toEqual(
      expect.arrayContaining([
        { address: shared.address, fiatCode: euro },
        { address: shared.address, fiatCode: dollar },
      ]),
    );
    for (const spaceId of subscribedSpaceIds) {
      expect((await rowOf(spaceId))?.state).toBe(MonthEndBalanceState.Complete);
    }
  });

  it('creates no row for a Workspace without a subscription', async () => {
    const spaceId = await insertSpace();
    safesBySpace.set(spaceId, [safeOn(zerionChain)]);

    await service.run(attempt());

    await expect(rowOf(spaceId)).resolves.toBeNull();
  });

  it('completes a Workspace with only testnet Safes with a total of 0', async () => {
    const spaceId = await insertSpace();
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [safeOn(testnet)]);

    await service.run(attempt());

    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Complete,
      payload: { total: '0', safeCount: 0 },
    });
  });

  it('keeps the Safes and currency of the row for the later attempts', async () => {
    const spaceId = await insertSpace();
    const flaky = safeOn(zerionChain);
    subscribedSpaceIds = [spaceId];
    currencies.set(spaceId, euro);
    safesBySpace.set(spaceId, [flaky]);
    failingAddresses = new Set([flaky.address]);
    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    currencies.set(spaceId, pound);
    safesBySpace.set(spaceId, [flaky, safeOn(zerionChain)]);
    failingAddresses.clear();
    portfolioCalls = [];

    await service.run(attempt());

    expect(portfolioCalls).toEqual([
      { address: flaky.address, fiatCode: euro },
    ]);
    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Complete,
      fiatCode: euro,
      payload: { safeCount: 1 },
    });
  });

  it('creates the row of a Workspace that subscribes after the first attempt', async () => {
    const [early, late] = await Promise.all([insertSpace(), insertSpace()]);
    subscribedSpaceIds = [early];
    await service.run(attempt());
    subscribedSpaceIds = [early, late];

    const report = await service.run(attempt());

    expect(report.rowsCreated).toBe(1);
    await expect(rowOf(late)).resolves.toMatchObject({
      state: MonthEndBalanceState.Complete,
    });
  });

  it('fetches nothing again once every row is closed', async () => {
    const spaceId = await insertSpace();
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [safeOn(zerionChain)]);
    await service.run(attempt());
    portfolioCalls = [];

    const report = await service.run(attempt());

    expect(portfolioCalls).toEqual([]);
    expect(report).toMatchObject({ rowsCreated: 0, rowsComplete: 0 });
  });

  it('leaves out a Workspace whose chain cannot be read and creates it later', async () => {
    const spaceId = await insertSpace();
    subscribedSpaceIds = [spaceId];
    const unknown = { ...safeOn(zerionChain), chainId: '0' };
    safesBySpace.set(spaceId, [unknown]);

    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    await expect(rowOf(spaceId)).resolves.toBeNull();
    safesBySpace.set(spaceId, [safeOn(zerionChain)]);
    await service.run(attempt());

    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Complete,
    });
  });

  it('leaves out a Safe on a chain the config service does not list', async () => {
    const spaceId = await insertSpace();
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [safeOn(zerionChain), safeOn(unlistedChain)]);

    await service.run(attempt());

    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Complete,
      payload: { safeCount: 1 },
    });
  });

  function withoutSession(error: Error): MonthEndCaptureService {
    return createService({
      startCaptureSession: vi.fn().mockRejectedValue(error),
    } as MockedObject<MonthEndSafeFetcher>);
  }

  async function openRowWithFailingSafe(): Promise<{
    spaceId: number;
    flaky: FakeSafe;
  }> {
    const spaceId = await insertSpace();
    const flaky = safeOn(zerionChain);
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [flaky]);
    failingAddresses = new Set([flaky.address]);
    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    return { spaceId, flaky };
  }

  it('leaves the rows open when no fetch session starts and the job retries', async () => {
    const { spaceId } = await openRowWithFailingSafe();
    const sessionError = new Error('No session');

    await expect(withoutSession(sessionError).run(attempt())).rejects.toThrow(
      sessionError,
    );

    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.InProgress,
      closedAt: null,
    });
  });

  it('closes the rows on the final attempt when no fetch session starts', async () => {
    const { spaceId, flaky } = await openRowWithFailingSafe();

    await expect(
      withoutSession(new Error('No session')).run(finalAttempt),
    ).resolves.toMatchObject({ rowsIncomplete: 1, rowsOpen: 0 });

    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      payload: {
        total: '0',
        safes: [
          {
            address: flaky.address,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndFetchError.RateLimited,
          },
        ],
      },
    });
  });

  it('closes no row as complete when Zerion cannot list its chains', async () => {
    const spaceId = await insertSpace();
    const safe = safeOn(zerionChain);
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [safe]);
    const lookupError = new Error('Zerion unavailable');
    const withoutChainList = createService(
      createFetcher({
        getChainIdToNetworkMapping: () => Promise.reject(lookupError),
      }),
    );

    await expect(withoutChainList.run(attempt())).rejects.toThrow(lookupError);
    await expect(withoutChainList.run(finalAttempt)).resolves.toMatchObject({
      rowsIncomplete: 1,
    });

    expect(portfolioCalls).toEqual([]);
    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      payload: {
        total: '0',
        safes: [
          {
            address: safe.address,
            status: MonthEndSafeStatus.Unavailable,
            error: MonthEndFetchError.NotAttempted,
          },
        ],
      },
    });
  });

  it('closes the open rows of an earlier period in the job of the next month', async () => {
    const spaceId = await insertSpace();
    const flaky = safeOn(zerionChain);
    subscribedSpaceIds = [spaceId];
    safesBySpace.set(spaceId, [flaky]);
    failingAddresses = new Set([flaky.address]);
    await expect(service.run(attempt())).rejects.toThrow(
      MonthEndCapturePendingError,
    );
    failingAddresses.clear();
    portfolioCalls = [];

    const report = await service.run(attempt({ periodEnd: nextPeriodEnd }));

    expect(report.rowsClosedLate).toBe(1);
    await expect(rowOf(spaceId)).resolves.toMatchObject({
      state: MonthEndBalanceState.Incomplete,
      payload: { total: '0' },
    });
    expect(portfolioCalls).toEqual([
      { address: flaky.address, fiatCode: DEFAULT_SPACE_CURRENCY },
    ]);
  });
});
