// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { balanceTokenBuilder } from '#/modules/balances/domain/entities/__tests__/balance.token.builder';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { monthEndSafeIdentityBuilder } from '#/modules/month-end-balances/domain/entities/__tests__/month-end-balance.builder';
import { MonthEndSafeSource } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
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
});
