// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { DEFAULT_TOKEN_LIST_FEATURE } from '#/modules/balances/domain/trusted-token-list.helper';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { SafesV2Service } from '#/modules/safe/routes/v2/safes.v2.service';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

const mockSafeRepository = vi.mocked({
  getSafe: vi.fn(),
  getTransactionQueue: vi.fn(),
} as MockedObject<ISafeRepository>);

const mockChainsRepository = vi.mocked({
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>);

const mockBalancesRepository = vi.mocked({
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>);

const mockPortfolioRepository = vi.mocked({
  getPortfolioSnapshot: vi.fn(),
} as MockedObject<IPortfolioRepository>);

const mockLoggingService = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const mockZerionRepository = vi.mocked({
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>);

// Chains Zerion lists per environment, keyed by chainId; anything else is unsupported.
const zerionNetworks: Record<'mainnet' | 'testnet', Record<string, string>> = {
  mainnet: { '1': 'ethereum', '137': 'polygon' },
  testnet: { '11155111': 'sepolia' },
};

const buildChain = (chainId: string, isTestnet = false): Chain =>
  chainBuilder().with('chainId', chainId).with('isTestnet', isTestnet).build();

const fiat = (): number => faker.number.int({ min: 1, max: 1_000_000 }) / 100;

const token = (args: { chainId: string; value: number }) =>
  tokenBalanceBuilder()
    .with('tokenInfo', tokenInfoBuilder().with('chainId', args.chainId).build())
    .with('balanceFiat', `${args.value}`)
    .build();

const deposit = (args: { chainId: string; value: number }) =>
  appBalanceBuilder()
    .with('groups', [
      appPositionGroupBuilder()
        .with('items', [
          appPositionBuilder()
            .with(
              'tokenInfo',
              tokenInfoBuilder().with('chainId', args.chainId).build(),
            )
            .with('type', PositionType.deposit)
            .with('balanceFiat', `${args.value}`)
            .build(),
        ])
        .build(),
    ])
    .build();

const snapshotOf = (tokens: Array<{ chainId: string; value: number }>) =>
  portfolioSnapshotBuilder()
    .with('tokenBalances', tokens.map(token))
    .with('positionBalances', [])
    .build();

describe('SafesV2Service', () => {
  let service: SafesV2Service;

  let fakeConfigurationService: FakeConfigurationService;

  const buildService = (): SafesV2Service =>
    new SafesV2Service(
      mockSafeRepository,
      mockChainsRepository,
      mockBalancesRepository,
      fakeConfigurationService,
      mockLoggingService,
      mockZerionRepository,
      mockPortfolioRepository,
    );

  // Rebuilds the service, which reads the feature flags in its constructor.
  const enableZerionTestnets = (): void => {
    fakeConfigurationService.set('features.zerionTestnets', true);
    service = buildService();
  };

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('mappings.safe.maxOverviews', 10);
    fakeConfigurationService.set('features.zerion', true);
    fakeConfigurationService.set('features.zerionTestnets', false);

    service = buildService();

    mockSafeRepository.getSafe.mockImplementation(({ address }) =>
      Promise.resolve(safeBuilder().with('address', address).build()),
    );
    mockSafeRepository.getTransactionQueue.mockResolvedValue({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    mockZerionRepository.getChainIdToNetworkMapping.mockImplementation(
      (isTestnet) =>
        Promise.resolve(zerionNetworks[isTestnet ? 'testnet' : 'mainnet']),
    );
    mockChainsRepository.getChain.mockImplementation((chainId: string) =>
      Promise.resolve(buildChain(chainId)),
    );
  });

  it('serves a testnet chain from the balances repo without touching Zerion', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(
      buildChain('11155111', true),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '9').build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '11155111', address }],
      trusted: false,
    });

    expect(result[0].fiatTotal).toBe('9');
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).not.toHaveBeenCalled();
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    { features: [DEFAULT_TOKEN_LIST_FEATURE], expected: true },
    { features: [], expected: false },
  ])(
    'sends trusted=$expected to the balances repo for trusted=true and features $features',
    async ({ features, expected }) => {
      const address = getAddress(faker.finance.ethereumAddress());
      mockChainsRepository.getChain.mockResolvedValue({
        ...buildChain('11155111', true),
        features,
      });
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      await service.getSafeOverview({
        currency: 'USD',
        addresses: [{ chainId: '11155111', address }],
        trusted: true,
      });

      expect(mockBalancesRepository.getBalances).toHaveBeenCalledWith(
        expect.objectContaining({ trusted: expected }),
      );
    },
  );

  it('serves a testnet chain from Zerion once testnets are enabled', async () => {
    enableZerionTestnets();
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(
      buildChain('11155111', true),
    );
    const testnetValue = fiat();
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      snapshotOf([{ chainId: '11155111', value: testnetValue }]),
    );

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '11155111', address }],
      trusted: false,
    });

    expect(Number(result[0].fiatTotal)).toBeCloseTo(testnetValue, 6);
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).toHaveBeenCalledExactlyOnceWith(true);
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('uses the snapshot for Zerion-listed chains and the balances repo for others, deduping getChain', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const chains: Record<string, Chain> = {
      '1': buildChain('1'),
      '10': buildChain('10'),
    };
    mockChainsRepository.getChain.mockImplementation((chainId: string) =>
      Promise.resolve(chains[chainId]),
    );
    const [snapshotValue, fallbackValue] = faker.helpers.uniqueArray(fiat, 2);
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      snapshotOf([{ chainId: '1', value: snapshotValue }]),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', String(fallbackValue)).build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [
        { chainId: '1', address },
        { chainId: '1', address: getAddress(faker.finance.ethereumAddress()) },
        { chainId: '10', address },
      ],
      trusted: false,
    });

    // getChain called once per unique chainId (1 and 10), not per entry.
    expect(mockChainsRepository.getChain).toHaveBeenCalledTimes(2);
    expect(mockBalancesRepository.getBalances).toHaveBeenCalledTimes(1);
    for (const overview of result.filter((o) => o.chainId === '1')) {
      expect(Number(overview.fiatTotal)).toBeCloseTo(snapshotValue, 6);
    }
    expect(
      Number(result.find((o) => o.chainId === '10')?.fiatTotal),
    ).toBeCloseTo(fallbackValue, 6);
    expect(result).toHaveLength(3);
  });

  it('does not fetch the snapshot for a non-Safe address and drops the entry', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('1'));
    // Address is not a Safe — getSafe rejects.
    mockSafeRepository.getSafe.mockRejectedValue(new Error('Not a Safe'));

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '1', address }],
      trusted: false,
    });

    expect(result).toHaveLength(0);
    // The Safe is validated first, so a non-Safe never triggers a Zerion call.
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it('drops the Safe (never $0) when both the snapshot and the balances repo fail', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('1'));
    mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new Error('Zerion down'),
    );
    mockBalancesRepository.getBalances.mockRejectedValue(
      new Error('balances upstream down'),
    );

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '1', address }],
      trusted: false,
    });

    expect(result).toHaveLength(0);
  });

  it('falls back to the balances repo (not $0) for a chain Zerion does not list', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('10'));
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '15').build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '10', address }],
      trusted: false,
    });

    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(result[0].fiatTotal).toBe('15');
  });

  it('falls back to the balances repo (not $0) when the Zerion chain lookup fails', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('1'));
    mockZerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new Error('Zerion unavailable'),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '12').build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '1', address }],
      trusted: false,
    });

    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(result[0].fiatTotal).toBe('12');
  });

  it('ignores non-finite token balances in the fallback reducer', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('10'));
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '20').build(),
      balanceBuilder().with('fiatBalance', 'not-a-number').build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '10', address }],
      trusted: false,
    });

    expect(result[0].fiatTotal).toBe('20');
  });

  it('sums the fallback balances without float error', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockChainsRepository.getChain.mockResolvedValue(buildChain('10'));
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '0.1').build(),
      balanceBuilder().with('fiatBalance', '0.2').build(),
    ]);

    const result = await service.getSafeOverview({
      currency: 'USD',
      addresses: [{ chainId: '10', address }],
      trusted: false,
    });

    expect(result[0].fiatTotal).toBe('0.3');
  });

  it('values each chain from one shared snapshot per wallet, with one snapshot read', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const currency = faker.finance.currencyCode();
    const trusted = faker.datatype.boolean();
    const [walletOnMainnet, depositOnMainnet, walletOnPolygon] = [
      fiat(),
      fiat(),
      fiat(),
    ];
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [
          token({ chainId: '1', value: walletOnMainnet }),
          token({ chainId: '137', value: walletOnPolygon }),
        ])
        .with('positionBalances', [
          deposit({ chainId: '1', value: depositOnMainnet }),
        ])
        .build(),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        { chainId: '1', address },
        { chainId: '137', address },
      ],
      trusted,
    });

    expect(mockPortfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(
      1,
    );
    expect(mockPortfolioRepository.getPortfolioSnapshot).toHaveBeenCalledWith({
      address,
      fiatCode: currency,
      trusted,
      isTestnet: false,
    });
    expect(
      Number(result.find(({ chainId }) => chainId === '1')?.fiatTotal),
    ).toBeCloseTo(walletOnMainnet + depositOnMainnet, 6);
    expect(
      Number(result.find(({ chainId }) => chainId === '137')?.fiatTotal),
    ).toBeCloseTo(walletOnPolygon, 6);
  });

  it('reads a separate snapshot for the same address on a testnet', async () => {
    enableZerionTestnets();
    mockChainsRepository.getChain.mockImplementation((chainId: string) =>
      Promise.resolve(buildChain(chainId, chainId === '11155111')),
    );
    const address = getAddress(faker.finance.ethereumAddress());
    const currency = faker.finance.currencyCode();
    const trusted = faker.datatype.boolean();
    const [onMainnet, onTestnet] = [fiat(), fiat()];
    mockPortfolioRepository.getPortfolioSnapshot.mockImplementation(
      ({ isTestnet }) =>
        Promise.resolve(
          portfolioSnapshotBuilder()
            .with('tokenBalances', [
              isTestnet
                ? token({ chainId: '11155111', value: onTestnet })
                : token({ chainId: '1', value: onMainnet }),
            ])
            .with('positionBalances', [])
            .build(),
        ),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        { chainId: '1', address },
        { chainId: '11155111', address },
      ],
      trusted,
    });

    expect(mockPortfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(
      2,
    );
    expect(mockPortfolioRepository.getPortfolioSnapshot).toHaveBeenCalledWith({
      address,
      fiatCode: currency,
      trusted,
      isTestnet: true,
    });
    expect(
      Number(result.find(({ chainId }) => chainId === '1')?.fiatTotal),
    ).toBeCloseTo(onMainnet, 6);
    expect(
      Number(result.find(({ chainId }) => chainId === '11155111')?.fiatTotal),
    ).toBeCloseTo(onTestnet, 6);
  });

  it('returns a real $0 for a Zerion chain with no rows in the snapshot', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [token({ chainId: '1', value: fiat() })])
        .with('positionBalances', [])
        .build(),
    );

    const [overview] = await service.getSafeOverview({
      currency: faker.finance.currencyCode(),
      addresses: [{ chainId: '137', address }],
      trusted: faker.datatype.boolean(),
    });

    expect(overview.fiatTotal).toBe('0');
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('falls back to the balances repo (not $0) when the snapshot fails', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const fallbackValue = fiat();
    mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new Error('Zerion down'),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', `${fallbackValue}`).build(),
    ]);

    const [overview] = await service.getSafeOverview({
      currency: faker.finance.currencyCode(),
      addresses: [{ chainId: '1', address }],
      trusted: faker.datatype.boolean(),
    });

    expect(Number(overview.fiatTotal)).toBeCloseTo(fallbackValue, 6);
    expect(mockBalancesRepository.getBalances).toHaveBeenCalledTimes(1);
  });
});
