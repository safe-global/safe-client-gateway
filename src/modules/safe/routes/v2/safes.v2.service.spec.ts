// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { getNumberString } from '#/domain/common/utils/utils';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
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
import type { AppBalance } from '#/modules/portfolio/domain/entities/app-balance.entity';
import type { TokenBalance } from '#/modules/portfolio/domain/entities/token-balance.entity';
import { SafeValuationHelper } from '#/modules/portfolio/domain/helpers/safe-valuation.helper';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { confirmationBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction-confirmation.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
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

const mockZerionRepository = vi.mocked({
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>);

const mockLoggingService = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const [mainnetChainId, otherMainnetChainId, testnetChainId, unlistedChainId] =
  faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 9 } }),
    4,
  );
const networkName = (): string =>
  faker.string.alpha({ length: 12, casing: 'lower' });

// Chains Zerion lists per environment, keyed by chainId; anything else is unlisted.
const zerionNetworks: Record<'mainnet' | 'testnet', Record<string, string>> = {
  mainnet: {
    [mainnetChainId]: networkName(),
    [otherMainnetChainId]: networkName(),
  },
  testnet: { [testnetChainId]: networkName() },
};

const chainsById: Record<string, Chain> = {
  [mainnetChainId]: chainBuilder()
    .with('chainId', mainnetChainId)
    .with('isTestnet', false)
    .build(),
  [otherMainnetChainId]: chainBuilder()
    .with('chainId', otherMainnetChainId)
    .with('isTestnet', false)
    .build(),
  [testnetChainId]: chainBuilder()
    .with('chainId', testnetChainId)
    .with('isTestnet', true)
    .build(),
  [unlistedChainId]: chainBuilder()
    .with('chainId', unlistedChainId)
    .with('isTestnet', false)
    .build(),
};

const fiat = (): string =>
  getNumberString(faker.number.int({ min: 1, max: 1_000_000 }) / 100);

const token = (args: { chainId: string; value: string }): TokenBalance =>
  tokenBalanceBuilder()
    .with('tokenInfo', tokenInfoBuilder().with('chainId', args.chainId).build())
    .with('balanceFiat', args.value)
    .build();

const deposit = (args: { chainId: string; value: string }): AppBalance =>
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
            .with('balanceFiat', args.value)
            .build(),
        ])
        .build(),
    ])
    .build();

describe('SafesV2Service', () => {
  const currency = faker.finance.currencyCode();
  let fakeConfigurationService: FakeConfigurationService;
  let service: SafesV2Service;

  const buildService = (): SafesV2Service =>
    new SafesV2Service(
      mockSafeRepository,
      new SafeValuationHelper(
        mockChainsRepository,
        mockSafeRepository,
        mockZerionRepository,
        mockPortfolioRepository,
        mockBalancesRepository,
        fakeConfigurationService,
        mockLoggingService,
      ),
      fakeConfigurationService,
      mockLoggingService,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('mappings.safe.maxOverviews', 10);
    fakeConfigurationService.set('features.zerion', true);
    fakeConfigurationService.set('features.zerionTestnets', false);
    service = buildService();

    mockChainsRepository.getChain.mockImplementation((chainId) => {
      const chain = chainsById[chainId];
      return chain
        ? Promise.resolve(chain)
        : Promise.reject(new Error(faker.lorem.sentence()));
    });
    mockSafeRepository.getSafe.mockImplementation(({ address }) =>
      Promise.resolve(safeBuilder().with('address', address).build()),
    );
    mockSafeRepository.getTransactionQueue.mockResolvedValue(
      pageBuilder<MultisigTransaction>()
        .with('results', [])
        .with('count', 0)
        .build(),
    );
    mockZerionRepository.getChainIdToNetworkMapping.mockImplementation(
      (isTestnet) =>
        Promise.resolve(
          isTestnet ? zerionNetworks.testnet : zerionNetworks.mainnet,
        ),
    );
  });

  it('values each chain from one shared snapshot per wallet', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const trusted = faker.datatype.boolean();
    const [walletOnMainnet, depositOnMainnet, walletOnOther] = [
      fiat(),
      fiat(),
      fiat(),
    ];
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [
          token({ chainId: mainnetChainId, value: walletOnMainnet }),
          token({ chainId: otherMainnetChainId, value: walletOnOther }),
        ])
        .with('positionBalances', [
          deposit({ chainId: mainnetChainId, value: depositOnMainnet }),
        ])
        .build(),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        { chainId: mainnetChainId, address },
        { chainId: otherMainnetChainId, address },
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
      result.map(({ chainId, fiatTotal }) => [chainId, fiatTotal]),
    ).toEqual([
      [mainnetChainId, sumDecimalStrings([walletOnMainnet, depositOnMainnet])],
      [otherMainnetChainId, sumDecimalStrings([walletOnOther])],
    ]);
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('reads a separate snapshot for the same address on a testnet once Zerion testnets are enabled', async () => {
    fakeConfigurationService.set('features.zerionTestnets', true);
    service = buildService();
    const address = getAddress(faker.finance.ethereumAddress());
    const [onMainnet, onTestnet] = [fiat(), fiat()];
    mockPortfolioRepository.getPortfolioSnapshot.mockImplementation(
      ({ isTestnet }) =>
        Promise.resolve(
          portfolioSnapshotBuilder()
            .with('tokenBalances', [
              isTestnet
                ? token({ chainId: testnetChainId, value: onTestnet })
                : token({ chainId: mainnetChainId, value: onMainnet }),
            ])
            .with('positionBalances', [])
            .build(),
        ),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        { chainId: mainnetChainId, address },
        { chainId: testnetChainId, address },
      ],
      trusted: false,
    });

    expect(mockPortfolioRepository.getPortfolioSnapshot).toHaveBeenCalledTimes(
      2,
    );
    expect(result.map(({ fiatTotal }) => fiatTotal)).toEqual([
      sumDecimalStrings([onMainnet]),
      sumDecimalStrings([onTestnet]),
    ]);
  });

  it('returns a real 0 for a Zerion chain with no rows in the snapshot', async () => {
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [
          token({ chainId: mainnetChainId, value: fiat() }),
        ])
        .with('positionBalances', [])
        .build(),
    );

    const [overview] = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: otherMainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(overview.fiatTotal).toBe('0');
    expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
  });

  it('sums the Transaction Service balances, without float error, for a chain Zerion does not list', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '0.1').build(),
      balanceBuilder().with('fiatBalance', '0.2').build(),
      balanceBuilder().with('fiatBalance', 'not-a-number').build(),
    ]);

    const [overview] = await service.getSafeOverview({
      currency,
      addresses: [{ chainId: unlistedChainId, address }],
      trusted: false,
    });

    expect(overview.fiatTotal).toBe('0.3');
    expect(mockBalancesRepository.getBalances).toHaveBeenCalledWith({
      chain: chainsById[unlistedChainId],
      safeAddress: address,
      fiatCode: currency,
      trusted: false,
    });
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it.each([
    { features: [DEFAULT_TOKEN_LIST_FEATURE], expected: true },
    { features: [], expected: false },
  ])(
    'sends trusted=$expected to the Transaction Service for trusted=true and features $features',
    async ({ features, expected }) => {
      mockChainsRepository.getChain.mockResolvedValue({
        ...chainsById[unlistedChainId],
        features,
      });
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      await service.getSafeOverview({
        currency,
        addresses: [
          {
            chainId: unlistedChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        trusted: true,
      });

      expect(mockBalancesRepository.getBalances).toHaveBeenCalledWith(
        expect.objectContaining({ trusted: expected }),
      );
    },
  );

  it('reads a testnet from the Transaction Service while Zerion testnets are disabled', async () => {
    mockBalancesRepository.getBalances.mockResolvedValue([]);

    await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: testnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(mockBalancesRepository.getBalances).toHaveBeenCalledTimes(1);
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).not.toHaveBeenCalled();
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it('falls back to the Transaction Service when the snapshot fails', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const value = fiat();
    mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', value).build(),
    ]);

    const [overview] = await service.getSafeOverview({
      currency,
      addresses: [{ chainId: mainnetChainId, address }],
      trusted: false,
    });

    expect(overview.fiatTotal).toBe(sumDecimalStrings([value]));
    expect(mockLoggingService.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LogType.PortfolioDegradedServe,
        source: 'SafesV2Service',
        safeAddress: address,
        balanceSource: 'balances_repo',
      }),
    );
  });

  it('falls back to the Transaction Service when the Zerion chain list fails', async () => {
    mockZerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([]);

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: mainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(result).toHaveLength(1);
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
    expect(mockBalancesRepository.getBalances).toHaveBeenCalledTimes(1);
  });

  it('drops the Safe, never showing 0, when the snapshot and the Transaction Service both fail', async () => {
    mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );
    mockBalancesRepository.getBalances.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: mainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(result).toEqual([]);
  });

  it('drops a non-Safe address without reading its snapshot', async () => {
    mockSafeRepository.getSafe.mockRejectedValue(
      new Error(faker.lorem.sentence()),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: mainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(result).toEqual([]);
    expect(mockPortfolioRepository.getPortfolioSnapshot).not.toHaveBeenCalled();
  });

  it('resolves each chain once and drops a Safe whose chain cannot be resolved', async () => {
    mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
      portfolioSnapshotBuilder()
        .with('tokenBalances', [])
        .with('positionBalances', [])
        .build(),
    );

    const result = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: mainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
        {
          chainId: mainnetChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
        {
          chainId: faker.string.numeric(10),
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
    });

    expect(mockChainsRepository.getChain).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(2);
  });

  it('counts the queue and the transactions awaiting the wallet', async () => {
    const walletAddress = getAddress(faker.finance.ethereumAddress());
    const transactions = [
      multisigTransactionBuilder()
        .with('confirmationsRequired', 2)
        .with('confirmations', [confirmationBuilder().build()])
        .build(),
      multisigTransactionBuilder()
        .with('confirmationsRequired', 2)
        .with('confirmations', [
          confirmationBuilder().with('owner', walletAddress).build(),
        ])
        .build(),
    ];
    mockSafeRepository.getTransactionQueue.mockResolvedValue(
      pageBuilder<MultisigTransaction>()
        .with('results', transactions)
        .with('count', transactions.length)
        .build(),
    );
    mockBalancesRepository.getBalances.mockResolvedValue([]);

    const [overview] = await service.getSafeOverview({
      currency,
      addresses: [
        {
          chainId: unlistedChainId,
          address: getAddress(faker.finance.ethereumAddress()),
        },
      ],
      trusted: false,
      walletAddress,
    });

    expect(overview.queued).toBe(transactions.length);
    expect(overview.awaitingConfirmation).toBe(1);
  });
});
