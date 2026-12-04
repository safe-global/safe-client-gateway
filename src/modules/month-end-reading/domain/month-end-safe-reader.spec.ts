// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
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
  MonthEndReadError,
  MonthEndSafeSource,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { MonthEndSafeReader } from '#/modules/month-end-reading/domain/month-end-safe-reader';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

const chainsRepository = {
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>;
const zerionRepository = {
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>;
const portfolioRepository = {
  getPortfolioSnapshot: vi.fn(),
} as MockedObject<IPortfolioRepository>;
const balancesRepository = {
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('MonthEndSafeReader', () => {
  const chain = chainBuilder().with('isTestnet', false).build();
  const safe = monthEndSafeIdentityBuilder()
    .with('chainId', chain.chainId)
    .build();
  const fiatCode = faker.finance.currencyCode();

  function createReader(isZerionEnabled: boolean): MonthEndSafeReader {
    const config = new FakeConfigurationService();
    config.set('monthEndCapture.zerionRequestsPerSecond', 1_000);
    config.set('features.zerion', isZerionEnabled);
    return new MonthEndSafeReader(
      {
        chainsRepository,
        portfolioRepository,
        balancesRepository,
        loggingService,
      },
      zerionRepository,
      config,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    chainsRepository.getChain.mockResolvedValue(chain);
    portfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [])
        .with('positionBalances', [])
        .build(),
    );
    balancesRepository.getBalances.mockResolvedValue([
      balanceBuilder()
        .with('token', balanceTokenBuilder().with('decimals', 18).build())
        .build(),
    ]);
  });

  it('starts a capture session that reads fresh Zerion snapshots of mainnets', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue({
      [chain.chainId]: faker.word.noun(),
    });

    const session = await createReader(true).startCaptureSession();
    const result = await session.read({ safe, fiatCode });

    expect(result).toMatchObject({ source: MonthEndSafeSource.Zerion });
    expect(
      zerionRepository.getChainIdToNetworkMapping,
    ).toHaveBeenCalledExactlyOnceWith(false);
    expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ fresh: true }),
    );
  });

  it('starts no capture session when Zerion cannot list its chains', async () => {
    const lookupError = new Error('Zerion unavailable');
    zerionRepository.getChainIdToNetworkMapping.mockRejectedValue(lookupError);

    await expect(createReader(true).startCaptureSession()).rejects.toThrow(
      lookupError,
    );
    expect(portfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(balancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('starts no capture session when Zerion lists no chain with positions', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue({});

    await expect(createReader(true).startCaptureSession()).rejects.toThrow(
      'Zerion lists no chain with positions',
    );
    expect(portfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(balancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('reads every Safe from the Transaction Service when Zerion is off', async () => {
    const session = await createReader(false).startCaptureSession();
    const result = await session.read({ safe, fiatCode });

    expect(result).toMatchObject({ source: MonthEndSafeSource.TxService });
    expect(zerionRepository.getChainIdToNetworkMapping).not.toHaveBeenCalled();
    expect(portfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it('starts a live session that reads cached snapshots and gives up on a 429', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue({
      [chain.chainId]: faker.word.noun(),
    });
    portfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new DataSourceError('Too many requests', 429),
    );

    const session = await createReader(true).startLiveSession({
      maxConcurrentRequests: 1,
    });
    const result = await session.read({ safe, fiatCode });

    expect(result).toMatchObject({ error: MonthEndReadError.RateLimited });
    expect(session.isMissingZerionChains).toBe(false);
    expect(
      portfolioRepository.getPortfolioSnapshot,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ fresh: false }),
    );
  });

  it('starts a live session without the Zerion chains when Zerion lists none', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue({});

    const session = await createReader(true).startLiveSession({
      maxConcurrentRequests: 1,
    });
    const result = await session.read({ safe, fiatCode });

    expect(session.isMissingZerionChains).toBe(true);
    expect(result).toMatchObject({ source: MonthEndSafeSource.TxService });
  });

  it('starts a live session with no Zerion chains to miss when Zerion is off', async () => {
    const session = await createReader(false).startLiveSession({
      maxConcurrentRequests: 1,
    });

    expect(session.isMissingZerionChains).toBe(false);
    expect(zerionRepository.getChainIdToNetworkMapping).not.toHaveBeenCalled();
  });

  it('reads live from the Transaction Service when Zerion cannot list chains', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new Error('Zerion unavailable'),
    );

    const session = await createReader(true).startLiveSession({
      maxConcurrentRequests: 1,
    });
    const result = await session.read({ safe, fiatCode });

    expect(session.isMissingZerionChains).toBe(true);
    expect(result).toMatchObject({ source: MonthEndSafeSource.TxService });
    expect(loggingService.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LogType.ZerionChainListError,
        source: MonthEndSafeReader.name,
      }),
    );
  });

  it('limits a live session to one request at once over both upstreams', async () => {
    const txServiceChain = chainBuilder().with('isTestnet', false).build();
    const txServiceSafe = monthEndSafeIdentityBuilder()
      .with('chainId', txServiceChain.chainId)
      .build();
    chainsRepository.getChain.mockImplementation((chainId) =>
      Promise.resolve(chainId === chain.chainId ? chain : txServiceChain),
    );
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue({
      [chain.chainId]: faker.word.noun(),
    });
    const snapshot = portfolioSnapshotBuilder()
      .with('tokenBalances', [])
      .with('positionBalances', [])
      .build();
    let releaseSnapshot: (value: typeof snapshot) => void = () => {};
    portfolioRepository.getPortfolioSnapshot.mockReturnValue(
      new Promise((resolve) => {
        releaseSnapshot = resolve;
      }),
    );

    const session = await createReader(true).startLiveSession({
      maxConcurrentRequests: 1,
    });
    const reads = Promise.all([
      session.read({ safe, fiatCode }),
      session.read({ safe: txServiceSafe, fiatCode }),
    ]);
    await vi.waitFor(() =>
      expect(portfolioRepository.getPortfolioSnapshot).toHaveBeenCalledOnce(),
    );
    await new Promise((resolve) => setImmediate(resolve));

    expect(balancesRepository.getBalances).not.toHaveBeenCalled();
    releaseSnapshot(snapshot);
    await reads;
    expect(balancesRepository.getBalances).toHaveBeenCalledOnce();
  });
});
