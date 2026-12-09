// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { LimitReachedError } from '#/datasources/network/entities/errors/limit-reached.error';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { balanceTokenBuilder } from '#/modules/balances/domain/entities/__tests__/balance.token.builder';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { monthEndSafeIdentityBuilder } from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import {
  MonthEndFetchError,
  MonthEndSafeSource,
  MonthEndSafeStatus,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import type {
  MonthEndFetchOptions,
  RequestThrottle,
} from '#/modules/month-end-balances/domain/fetching/entities/month-end-fetch.entity';
import { MonthEndFetchSession } from '#/modules/month-end-balances/domain/fetching/month-end-fetch-session';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';

const chainsRepository = {
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>;
const portfolioRepository = {
  getPortfolioSnapshot: vi.fn(),
} as MockedObject<IPortfolioRepository>;
const balancesRepository = {
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

class CountingThrottle implements RequestThrottle {
  public requests = 0;

  public async run<T>(request: () => Promise<T>): Promise<T> {
    this.requests++;
    return await request();
  }
}

describe('MonthEndFetchSession', () => {
  const chain = chainBuilder().with('isTestnet', false).build();
  const safe = monthEndSafeIdentityBuilder()
    .with('chainId', chain.chainId)
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .build();
  const fiatCode = faker.finance.currencyCode();
  const emptySnapshot = portfolioSnapshotBuilder()
    .with('tokenBalances', [])
    .with('positionBalances', [])
    .build();

  function startSession(
    options: Partial<MonthEndFetchOptions> = {},
  ): MonthEndFetchSession {
    return new MonthEndFetchSession(
      {
        chainsRepository,
        portfolioRepository,
        balancesRepository,
        loggingService,
      },
      {
        zerionChainIds: new Set([chain.chainId]),
        isMissingZerionChains: false,
        isFresh: faker.datatype.boolean(),
        retriesRateLimited: true,
        zerionThrottle: new CountingThrottle(),
        txServiceThrottle: new CountingThrottle(),
        ...options,
      },
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    chainsRepository.getChain.mockResolvedValue(chain);
  });

  it.each([true, false])(
    'fetches from Zerion with fresh: %s',
    async (isFresh) => {
      portfolioRepository.getPortfolioSnapshot.mockResolvedValue(emptySnapshot);

      await startSession({ isFresh }).fetch({ safe, fiatCode });

      expect(
        portfolioRepository.getPortfolioSnapshot,
      ).toHaveBeenCalledExactlyOnceWith({
        address: safe.address,
        fiatCode,
        trusted: true,
        isTestnet: false,
        fresh: isFresh,
      });
    },
  );

  it('sends every Zerion request through the throttle', async () => {
    portfolioRepository.getPortfolioSnapshot
      .mockRejectedValueOnce(new DataSourceError('Bad gateway', 502))
      .mockResolvedValueOnce(emptySnapshot);
    const zerionThrottle = new CountingThrottle();

    await startSession({ zerionThrottle }).fetch({ safe, fiatCode });

    expect(zerionThrottle.requests).toBe(2);
  });

  it('sends every Transaction Service request through its throttle', async () => {
    balancesRepository.getBalances
      .mockRejectedValueOnce(new DataSourceError('Bad gateway', 502))
      .mockResolvedValueOnce([]);
    const zerionThrottle = new CountingThrottle();
    const txServiceThrottle = new CountingThrottle();

    await startSession({
      zerionChainIds: new Set(),
      zerionThrottle,
      txServiceThrottle,
    }).fetch({ safe, fiatCode });

    expect(txServiceThrottle.requests).toBe(2);
    expect(zerionThrottle.requests).toBe(0);
  });

  it('fetches one snapshot for the Safes of one address on many chains', async () => {
    const otherChain = chainBuilder().with('isTestnet', false).build();
    chainsRepository.getChain.mockImplementation((chainId) =>
      Promise.resolve(chainId === chain.chainId ? chain : otherChain),
    );
    portfolioRepository.getPortfolioSnapshot.mockResolvedValue(emptySnapshot);
    const session = startSession({
      zerionChainIds: new Set([chain.chainId, otherChain.chainId]),
    });

    await Promise.all([
      session.fetch({ safe, fiatCode }),
      session.fetch({
        safe: { ...safe, chainId: otherChain.chainId },
        fiatCode,
      }),
    ]);

    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledOnce();
  });

  it('fetches the snapshot again for a later Safe after a failed fetch', async () => {
    const otherChain = chainBuilder().with('isTestnet', false).build();
    chainsRepository.getChain.mockImplementation((chainId) =>
      Promise.resolve(chainId === chain.chainId ? chain : otherChain),
    );
    portfolioRepository.getPortfolioSnapshot
      .mockRejectedValueOnce(new DataSourceError('Not found', 404))
      .mockResolvedValueOnce(emptySnapshot);
    const session = startSession({
      zerionChainIds: new Set([chain.chainId, otherChain.chainId]),
    });

    const first = await session.fetch({ safe, fiatCode });
    const later = await session.fetch({
      safe: { ...safe, chainId: otherChain.chainId },
      fiatCode,
    });

    expect(first).toMatchObject({ status: MonthEndSafeStatus.Unavailable });
    expect(later).toMatchObject({ status: MonthEndSafeStatus.Fetched });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(2);
  });

  it('retries a 5xx response once', async () => {
    portfolioRepository.getPortfolioSnapshot
      .mockRejectedValueOnce(new DataSourceError('Bad gateway', 502))
      .mockResolvedValueOnce(emptySnapshot);

    const result = await startSession().fetch({ safe, fiatCode });

    expect(result).toMatchObject({
      status: MonthEndSafeStatus.Fetched,
      source: MonthEndSafeSource.Zerion,
      total: '0',
    });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(2);
  });

  it('retries a 429 response once when the session allows it, counting both', async () => {
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new DataSourceError('Too many requests', 429),
    );
    const session = startSession({ retriesRateLimited: true });

    const result = await session.fetch({ safe, fiatCode });

    expect(result).toMatchObject({ error: MonthEndFetchError.RateLimited });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(2);
    expect(session.rateLimitedResponses).toBe(2);
  });

  it('gives up on a 429 response when the session does not retry it', async () => {
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new DataSourceError('Too many requests', 429),
    );
    const session = startSession({ retriesRateLimited: false });

    const result = await session.fetch({ safe, fiatCode });

    expect(result).toMatchObject({ error: MonthEndFetchError.RateLimited });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledOnce();
    expect(session.rateLimitedResponses).toBe(1);
  });

  it('does not retry the gateway rate limit and counts it', async () => {
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new LimitReachedError(),
    );
    const session = startSession({ retriesRateLimited: true });

    const result = await session.fetch({ safe, fiatCode });

    expect(result).toMatchObject({
      status: MonthEndSafeStatus.Unavailable,
      error: MonthEndFetchError.RateLimited,
    });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledOnce();
    expect(session.rateLimitedResponses).toBe(1);
  });

  it('does not retry a 4xx response other than 429', async () => {
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new DataSourceError('Not found', 404),
    );

    const result = await startSession().fetch({ safe, fiatCode });

    expect(result).toMatchObject({ error: MonthEndFetchError.UpstreamError });
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledOnce();
  });

  it('fetches a chain Zerion does not support from the Transaction Service', async () => {
    balancesRepository.getBalances.mockResolvedValue([
      balanceBuilder()
        .with('token', balanceTokenBuilder().with('decimals', 18).build())
        .build(),
    ]);

    const result = await startSession({ zerionChainIds: new Set() }).fetch({
      safe,
      fiatCode,
    });

    expect(result).toMatchObject({
      status: MonthEndSafeStatus.Fetched,
      source: MonthEndSafeSource.TxService,
    });
    expect(portfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it('marks a response that does not fit the holding shape as invalid', async () => {
    balancesRepository.getBalances.mockResolvedValue([
      balanceBuilder()
        .with('token', balanceTokenBuilder().with('decimals', 18).build())
        .with('fiatBalance', faker.lorem.word())
        .build(),
    ]);

    const result = await startSession({ zerionChainIds: new Set() }).fetch({
      safe,
      fiatCode,
    });

    expect(result).toMatchObject({
      status: MonthEndSafeStatus.Unavailable,
      error: MonthEndFetchError.InvalidResponse,
    });
  });

  it('logs an unavailable Safe without its address', async () => {
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new DataSourceError(`No wallet ${safe.address}`, 404),
    );

    await startSession().fetch({ safe, fiatCode });

    expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.MonthEndCaptureError,
      event: 'Safe unavailable',
      chainId: chain.chainId,
      error: MonthEndFetchError.UpstreamError,
      errorName: 'Error',
      statusCode: 404,
    });
  });
});
