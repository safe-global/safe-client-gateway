// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { ZodError } from 'zod';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { DEFAULT_TOKEN_LIST_FEATURE } from '#/modules/balances/domain/trusted-token-list.helper';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { portfolioSnapshotBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio-snapshot.builder';
import { SafeValuationHelper } from '#/modules/portfolio/domain/helpers/safe-valuation.helper';
import type { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

const mockChainsRepository = vi.mocked({
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>);

const mockSafeRepository = vi.mocked({
  getSafe: vi.fn(),
} as MockedObject<ISafeRepository>);

const mockZerionRepository = vi.mocked({
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>);

const mockPortfolioRepository = vi.mocked({
  getPortfolioSnapshot: vi.fn(),
} as MockedObject<IPortfolioRepository>);

const mockBalancesRepository = vi.mocked({
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>);

const mockLoggingService = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const [listedChainId, otherListedChainId, testnetChainId, unlistedChainId] =
  faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 9 } }),
    4,
  );

const buildChain = (chainId: string, isTestnet = false): Chain =>
  chainBuilder()
    .with('chainId', chainId)
    .with('isTestnet', isTestnet)
    .with('features', [])
    .build();

const chainsById: Record<string, Chain> = {
  [listedChainId]: buildChain(listedChainId),
  [otherListedChainId]: buildChain(otherListedChainId),
  [testnetChainId]: buildChain(testnetChainId, true),
  [unlistedChainId]: buildChain(unlistedChainId),
};

const networkName = (): string =>
  faker.string.alpha({ length: 12, casing: 'lower' });

describe('SafeValuationHelper', () => {
  const currency = faker.finance.currencyCode();
  const source = faker.word.noun();
  let fakeConfigurationService: FakeConfigurationService;
  let helper: SafeValuationHelper;

  const buildHelper = (): SafeValuationHelper =>
    new SafeValuationHelper(
      mockChainsRepository,
      mockSafeRepository,
      mockZerionRepository,
      mockPortfolioRepository,
      mockBalancesRepository,
      fakeConfigurationService,
      mockLoggingService,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('features.zerion', true);
    fakeConfigurationService.set('features.zerionTestnets', true);
    helper = buildHelper();

    mockChainsRepository.getChain.mockImplementation((chainId) => {
      const chain = chainsById[chainId];
      return chain
        ? Promise.resolve(chain)
        : Promise.reject(new Error(faker.lorem.sentence()));
    });
    mockSafeRepository.getSafe.mockImplementation(({ address }) =>
      Promise.resolve(safeBuilder().with('address', address).build()),
    );
    mockZerionRepository.getChainIdToNetworkMapping.mockImplementation(
      (isTestnet) =>
        Promise.resolve(
          isTestnet
            ? { [testnetChainId]: networkName() }
            : {
                [listedChainId]: networkName(),
                [otherListedChainId]: networkName(),
              },
        ),
    );
  });

  describe('resolveSafes', () => {
    it('resolves each chain once and each Safe, in request order', async () => {
      const [first, second] = [
        getAddress(faker.finance.ethereumAddress()),
        getAddress(faker.finance.ethereumAddress()),
      ];

      const resolved = await helper.resolveSafes({
        safes: [
          { chainId: listedChainId, address: first },
          { chainId: listedChainId, address: second },
          { chainId: unlistedChainId, address: first },
        ],
        currency,
        trusted: false,
        source,
      });

      expect(mockChainsRepository.getChain).toHaveBeenCalledTimes(2);
      expect(
        resolved.map(({ chain, address, safe }) => [
          chain.chainId,
          address,
          safe.address,
        ]),
      ).toEqual([
        [listedChainId, first, first],
        [listedChainId, second, second],
        [unlistedChainId, first, first],
      ]);
    });

    it('leaves out a Safe whose chain cannot be resolved', async () => {
      const chainId = faker.string.numeric(10);

      const resolved = await helper.resolveSafes({
        safes: [
          { chainId, address: getAddress(faker.finance.ethereumAddress()) },
        ],
        currency,
        trusted: false,
        source,
      });

      expect(resolved).toEqual([]);
      expect(mockSafeRepository.getSafe).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.stringContaining(`Error while getting chain ${chainId}`),
      );
    });

    it('leaves out an address that is not a Safe, at debug level, and reads no snapshot for it', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const message = faker.lorem.sentence();
      mockSafeRepository.getSafe.mockRejectedValue(new Error(message));

      const resolved = await helper.resolveSafes({
        safes: [{ chainId: listedChainId, address }],
        currency,
        trusted: false,
        source,
      });

      expect(resolved).toEqual([]);
      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).not.toHaveBeenCalled();
      expect(mockLoggingService.debug).toHaveBeenCalledWith({
        type: LogType.PortfolioRequestError,
        source,
        event: 'Safe could not be resolved',
        safeAddress: address,
        chainId: listedChainId,
        detail: message,
      });
    });

    it('reads one snapshot per address and environment, for Zerion chains only', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const trusted = faker.datatype.boolean();
      mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(
        portfolioSnapshotBuilder().build(),
      );
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      await helper.resolveSafes({
        safes: [
          { chainId: listedChainId, address },
          { chainId: otherListedChainId, address },
          { chainId: testnetChainId, address },
          { chainId: unlistedChainId, address },
        ],
        currency,
        trusted,
        source,
      });

      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).toHaveBeenCalledTimes(2);
      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).toHaveBeenNthCalledWith(1, {
        address,
        fiatCode: currency,
        trusted,
        isTestnet: false,
      });
      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).toHaveBeenNthCalledWith(2, {
        address,
        fiatCode: currency,
        trusted,
        isTestnet: true,
      });
    });
  });

  describe('getValuation', () => {
    it('values a Safe on a Zerion chain from its snapshot', async () => {
      const snapshot = portfolioSnapshotBuilder().build();
      mockPortfolioRepository.getPortfolioSnapshot.mockResolvedValue(snapshot);

      const [resolved] = await helper.resolveSafes({
        safes: [
          {
            chainId: listedChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).resolves.toEqual({
        source: 'zerion',
        snapshot,
      });
      expect(mockBalancesRepository.getBalances).not.toHaveBeenCalled();
    });

    it('values a Safe on a chain Zerion does not list from the Transaction Service', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const balances = [balanceBuilder().build()];
      mockBalancesRepository.getBalances.mockResolvedValue(balances);

      const [resolved] = await helper.resolveSafes({
        safes: [{ chainId: unlistedChainId, address }],
        currency,
        trusted: true,
        source,
      });

      await expect(resolved.getValuation()).resolves.toEqual({
        source: 'tx_service',
        balances,
      });
      expect(mockBalancesRepository.getBalances).toHaveBeenCalledWith({
        chain: chainsById[unlistedChainId],
        safeAddress: address,
        fiatCode: currency,
        trusted: false,
      });
      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).not.toHaveBeenCalled();
    });

    it('sends trusted to the Transaction Service on a chain with the default token list', async () => {
      mockChainsRepository.getChain.mockResolvedValue({
        ...chainsById[unlistedChainId],
        features: [DEFAULT_TOKEN_LIST_FEATURE],
      });
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      const [resolved] = await helper.resolveSafes({
        safes: [
          {
            chainId: unlistedChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        currency,
        trusted: true,
        source,
      });
      await resolved.getValuation();

      expect(mockBalancesRepository.getBalances).toHaveBeenCalledWith(
        expect.objectContaining({ trusted: true }),
      );
    });

    it('values every chain from the Transaction Service while Zerion is disabled', async () => {
      fakeConfigurationService.set('features.zerion', false);
      helper = buildHelper();
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      const [resolved] = await helper.resolveSafes({
        safes: [
          {
            chainId: listedChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).resolves.toMatchObject({
        source: 'tx_service',
      });
      expect(
        mockZerionRepository.getChainIdToNetworkMapping,
      ).not.toHaveBeenCalled();
    });

    it('values testnets from the Transaction Service while Zerion testnets are disabled', async () => {
      fakeConfigurationService.set('features.zerionTestnets', false);
      helper = buildHelper();
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      const [resolved] = await helper.resolveSafes({
        safes: [
          {
            chainId: testnetChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).resolves.toMatchObject({
        source: 'tx_service',
      });
      expect(
        mockZerionRepository.getChainIdToNetworkMapping,
      ).not.toHaveBeenCalled();
    });

    it('values from the Transaction Service when the Zerion chain list fails', async () => {
      const message = faker.lorem.sentence();
      mockZerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
        new Error(message),
      );
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      const [resolved] = await helper.resolveSafes({
        safes: [
          {
            chainId: listedChainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).resolves.toMatchObject({
        source: 'tx_service',
      });
      expect(
        mockPortfolioRepository.getPortfolioSnapshot,
      ).not.toHaveBeenCalled();
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.ZerionChainListError,
        source,
        event: 'Zerion chain lookup failed',
        isTestnet: false,
        detail: message,
      });
    });

    it('falls back to the Transaction Service, logged as degraded, when the snapshot fails', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const balances = [balanceBuilder().build()];
      const message = faker.lorem.sentence();
      mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
        new Error(message),
      );
      mockBalancesRepository.getBalances.mockResolvedValue(balances);

      const [resolved] = await helper.resolveSafes({
        safes: [{ chainId: listedChainId, address }],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).resolves.toEqual({
        source: 'tx_service',
        balances,
      });
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.PortfolioRequestError,
        source,
        event: 'Portfolio request failed',
        safeAddress: address,
        detail: message,
      });
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.PortfolioDegradedServe,
        source,
        safeAddress: address,
        chainId: listedChainId,
        balanceSource: 'balances_repo',
      });
    });

    it('logs a malformed snapshot as schema drift', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      mockPortfolioRepository.getPortfolioSnapshot.mockRejectedValue(
        new ZodError([]),
      );
      mockBalancesRepository.getBalances.mockResolvedValue([]);

      await helper.resolveSafes({
        safes: [{ chainId: listedChainId, address }],
        currency,
        trusted: false,
        source,
      });

      expect(mockLoggingService.error).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LogType.PortfolioRequestError,
          source,
          event: 'Portfolio schema drift',
          safeAddress: address,
        }),
      );
    });

    it('rejects, logged as unavailable, when the Transaction Service fails', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const error = new Error(faker.lorem.sentence());
      mockBalancesRepository.getBalances.mockRejectedValue(error);

      const [resolved] = await helper.resolveSafes({
        safes: [{ chainId: unlistedChainId, address }],
        currency,
        trusted: false,
        source,
      });

      await expect(resolved.getValuation()).rejects.toThrow(error);
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.PortfolioDegradedServe,
        source,
        safeAddress: address,
        chainId: unlistedChainId,
        balanceSource: 'unavailable',
        detail: error.message,
      });
    });
  });
});
