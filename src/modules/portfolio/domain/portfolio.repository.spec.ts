// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { portfolioBuilder } from '#/modules/portfolio/domain/entities/__tests__/portfolio.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import { PortfolioSchema } from '#/modules/portfolio/domain/entities/portfolio.entity';
import { PortfolioSnapshotSchema } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import { PortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository';
import type { IPortfolioApi } from '#/modules/portfolio/interfaces/portfolio-api.interface';
import type { ZerionCacheService } from '#/modules/zerion/datasources/zerion-cache.service';
import { rawify } from '#/validation/entities/raw.entity';

describe('PortfolioRepository', () => {
  let repository: PortfolioRepository;
  let mockPortfolioApi: MockedObject<IPortfolioApi>;
  let mockCacheService: MockedObject<ICacheService>;
  let mockConfigService: MockedObject<IConfigurationService>;
  let mockZerionCache: MockedObject<ZerionCacheService>;

  const defaultCacheTtl = 30;
  const afterTransactionTtlSeconds = 20;
  // About 0.001 USD in each currency, so 50 USD is about 0.001 BTC.
  const dustThresholds = { USD: 0.001, BTC: 0.000_000_02 };

  beforeEach(() => {
    vi.resetAllMocks();

    mockPortfolioApi = {
      getPortfolio: vi.fn(),
    } as MockedObject<IPortfolioApi>;

    mockCacheService = {
      hGet: vi.fn(),
      hSet: vi.fn(),
      deleteByKey: vi.fn(),
      getCounter: vi.fn(),
    } as MockedObject<ICacheService>;
    mockCacheService.getCounter.mockResolvedValue(null);

    mockConfigService = {
      get: vi.fn(),
      getOrThrow: vi.fn().mockImplementation((key: string) => {
        if (key === 'portfolio.cache.ttlSeconds') {
          return defaultCacheTtl;
        }
        if (key === 'portfolio.cache.afterTransactionTtlSeconds') {
          return afterTransactionTtlSeconds;
        }
        if (key === 'portfolio.filters.dustThresholds') {
          return dustThresholds;
        }
        throw new Error(`Unexpected config key: ${key}`);
      }),
    } as unknown as MockedObject<IConfigurationService>;

    mockZerionCache = {
      invalidate: vi.fn(),
    } as MockedObject<ZerionCacheService>;

    repository = new PortfolioRepository(
      mockPortfolioApi,
      mockCacheService,
      mockConfigService,
      mockZerionCache,
    );
  });

  describe('getPortfolio', () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const fiatCode = 'USD';

    describe('caching', () => {
      it('should return cached portfolio if available', async () => {
        const cachedPortfolio = portfolioBuilder().build();

        mockCacheService.hGet.mockResolvedValueOnce(
          JSON.stringify(cachedPortfolio),
        );

        const result = await repository.getPortfolio({
          address,
          fiatCode,
        });

        expect(result).toEqual(cachedPortfolio);
        expect(mockPortfolioApi.getPortfolio).not.toHaveBeenCalled();
      });

      it('should fetch and cache portfolio if not cached', async () => {
        const portfolio = portfolioBuilder().build();
        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
        });

        expect(result).toEqual(portfolio);
        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledWith({
          address,
          fiatCode,
          isTestnet: undefined,
          sync: undefined,
        });

        const cacheDir = CacheRouter.getPortfolioCacheDir({
          address,
          fiatCode,
        });

        expect(mockCacheService.hSet).toHaveBeenCalledWith(
          cacheDir,
          expect.any(String),
          defaultCacheTtl,
          undefined,
        );

        const cachedValue = JSON.parse(mockCacheService.hSet.mock.calls[0][1]);
        expect(cachedValue).toMatchObject(expect.objectContaining(portfolio));
      });

      it('should bypass cache when sync is true', async () => {
        const freshPortfolio = portfolioBuilder().build();
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(freshPortfolio));

        await repository.getPortfolio({
          address,
          fiatCode,
          sync: true,
        });

        expect(mockCacheService.hGet).not.toHaveBeenCalled();
        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledWith({
          address,
          fiatCode,
          isTestnet: undefined,
          sync: true,
        });
      });
    });

    describe('filtering', () => {
      it('should filter by chain IDs', async () => {
        const chain1TokenInfo = tokenInfoBuilder().with('chainId', '1').build();
        const chain10TokenInfo = tokenInfoBuilder()
          .with('chainId', '10')
          .build();

        const chain1Token = tokenBalanceBuilder()
          .with('tokenInfo', chain1TokenInfo)
          .build();
        const chain10Token = tokenBalanceBuilder()
          .with('tokenInfo', chain10TokenInfo)
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [chain1Token, chain10Token])
          .with('positionBalances', [])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.tokenBalances).toHaveLength(1);
        expect(result.tokenBalances[0].tokenInfo.chainId).toBe('1');
      });

      it('should filter by trusted tokens', async () => {
        const trustedTokenInfo = tokenInfoBuilder()
          .with('trusted', true)
          .build();
        const untrustedTokenInfo = tokenInfoBuilder()
          .with('trusted', false)
          .build();

        const trustedToken = tokenBalanceBuilder()
          .with('tokenInfo', trustedTokenInfo)
          .build();
        const untrustedToken = tokenBalanceBuilder()
          .with('tokenInfo', untrustedTokenInfo)
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [trustedToken, untrustedToken])
          .with('positionBalances', [])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          trusted: true,
        });

        expect(result.tokenBalances).toHaveLength(1);
        expect(result.tokenBalances[0].tokenInfo.trusted).toBe(true);
      });

      it('should filter dust positions when excludeDust is true', async () => {
        const largeBalance = tokenBalanceBuilder()
          .with('balanceFiat', '100')
          .build();
        const dustBalance = tokenBalanceBuilder()
          .with('balanceFiat', '0.0005')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [largeBalance, dustBalance])
          .with('positionBalances', [])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          excludeDust: true,
        });

        expect(result.tokenBalances).toHaveLength(1);
        expect(result.tokenBalances[0].balanceFiat).toBe('100');
      });

      it.each(['BTC', 'btc'])(
        'keeps a holding and a position of about 25 USD valued in %s, and drops dust',
        async (btc) => {
          const holding = tokenBalanceBuilder()
            .with('balanceFiat', '0.0005')
            .build();
          const dust = tokenBalanceBuilder()
            .with('balanceFiat', '0.00000001')
            .build();
          const position = appPositionBuilder()
            .with('balanceFiat', '0.0005')
            .build();
          const dustPosition = appPositionBuilder()
            .with('balanceFiat', '0.00000001')
            .build();
          const app = appBalanceBuilder()
            .with('groups', [
              appPositionGroupBuilder()
                .with('items', [position, dustPosition])
                .build(),
            ])
            .build();
          const portfolio = portfolioBuilder()
            .with('tokenBalances', [holding, dust])
            .with('positionBalances', [app])
            .build();
          mockCacheService.hGet.mockResolvedValue(null);
          mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

          const result = await repository.getPortfolio({
            address,
            fiatCode: btc,
            excludeDust: true,
          });

          expect(result.tokenBalances).toEqual([holding]);
          expect(
            result.positionBalances.flatMap(({ groups }) =>
              groups.flatMap(({ items }) => items),
            ),
          ).toEqual([position]);
        },
      );

      it('fails instead of filtering with a currency that has no threshold', async () => {
        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(
          rawify(portfolioBuilder().build()),
        );

        await expect(
          repository.getPortfolio({
            address,
            fiatCode: 'XYZ',
            excludeDust: true,
          }),
        ).rejects.toThrow('No dust threshold for currency XYZ');
      });

      it('should recalculate totals after filtering', async () => {
        const chain1TokenInfo = tokenInfoBuilder().with('chainId', '1').build();
        const chain10TokenInfo = tokenInfoBuilder()
          .with('chainId', '10')
          .build();

        const chain1Token = tokenBalanceBuilder()
          .with('tokenInfo', chain1TokenInfo)
          .with('balanceFiat', '100')
          .build();
        const chain10Token = tokenBalanceBuilder()
          .with('tokenInfo', chain10TokenInfo)
          .with('balanceFiat', '50')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [chain1Token, chain10Token])
          .with('positionBalances', [])
          .with('totalBalanceFiat', '150')
          .with('totalTokenBalanceFiat', '150')
          .with('totalPositionsBalanceFiat', '0')
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.totalTokenBalanceFiat).toBe('100');
        expect(result.totalPositionsBalanceFiat).toBe('0');
        expect(result.totalBalanceFiat).toBe('100');
      });

      it('should sum recalculated totals without float error', async () => {
        const chainId = faker.string.numeric(3);
        const tokenInfo = tokenInfoBuilder().with('chainId', chainId).build();
        const tokens = ['0.1', '0.2'].map((balanceFiat) =>
          tokenBalanceBuilder()
            .with('tokenInfo', tokenInfo)
            .with('balanceFiat', balanceFiat)
            .build(),
        );
        const portfolio = portfolioBuilder()
          .with('tokenBalances', tokens)
          .with('positionBalances', [])
          .build();
        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: [chainId],
        });

        expect(result.totalTokenBalanceFiat).toBe('0.3');
        expect(result.totalBalanceFiat).toBe('0.3');
      });

      it('should filter position groups by chain IDs', async () => {
        const chain1PositionTokenInfo = tokenInfoBuilder()
          .with('chainId', '1')
          .build();
        const chain10PositionTokenInfo = tokenInfoBuilder()
          .with('chainId', '10')
          .build();

        const chain1Position = appPositionBuilder()
          .with('tokenInfo', {
            ...chain1PositionTokenInfo,
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '100')
          .build();
        const chain10Position = appPositionBuilder()
          .with('tokenInfo', {
            ...chain10PositionTokenInfo,
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '50')
          .build();

        const group1 = appPositionGroupBuilder()
          .with('name', 'Group 1')
          .with('items', [chain1Position, chain10Position])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group1])
          .with('balanceFiat', '150')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .with('totalBalanceFiat', '150')
          .with('totalTokenBalanceFiat', '0')
          .with('totalPositionsBalanceFiat', '150')
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.positionBalances).toHaveLength(1);
        expect(result.positionBalances[0].groups).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].items).toHaveLength(1);
        expect(
          result.positionBalances[0].groups[0].items[0].tokenInfo.chainId,
        ).toBe('1');
        expect(result.positionBalances[0].balanceFiat).toBe('100');
      });

      it('should filter position groups by trusted tokens', async () => {
        const trustedPositionTokenInfo = tokenInfoBuilder()
          .with('trusted', true)
          .build();
        const untrustedPositionTokenInfo = tokenInfoBuilder()
          .with('trusted', false)
          .build();

        const trustedPosition = appPositionBuilder()
          .with('tokenInfo', {
            ...trustedPositionTokenInfo,
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '100')
          .build();
        const untrustedPosition = appPositionBuilder()
          .with('tokenInfo', {
            ...untrustedPositionTokenInfo,
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '50')
          .build();

        const group = appPositionGroupBuilder()
          .with('name', 'Test Group')
          .with('items', [trustedPosition, untrustedPosition])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group])
          .with('balanceFiat', '150')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          trusted: true,
        });

        expect(result.positionBalances).toHaveLength(1);
        expect(result.positionBalances[0].groups).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].items).toHaveLength(1);
        expect(
          result.positionBalances[0].groups[0].items[0].tokenInfo.trusted,
        ).toBe(true);
        expect(result.positionBalances[0].balanceFiat).toBe('100');
      });

      it('should filter dust positions from groups when excludeDust is true', async () => {
        const largePosition = appPositionBuilder()
          .with('balanceFiat', '100')
          .build();
        const dustPosition = appPositionBuilder()
          .with('balanceFiat', '0.0005')
          .build();

        const group = appPositionGroupBuilder()
          .with('name', 'Test Group')
          .with('items', [largePosition, dustPosition])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group])
          .with('balanceFiat', '100.5')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          excludeDust: true,
        });

        expect(result.positionBalances).toHaveLength(1);
        expect(result.positionBalances[0].groups).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].items).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].items[0].balanceFiat).toBe(
          '100',
        );
        expect(result.positionBalances[0].balanceFiat).toBe('100');
      });

      it('should not filter loan positions with negative balances as dust', async () => {
        const depositPosition = appPositionBuilder()
          .with('balanceFiat', '100')
          .build();
        const loanPosition = appPositionBuilder()
          .with('balanceFiat', '-50')
          .build();

        const group = appPositionGroupBuilder()
          .with('name', 'Lending')
          .with('items', [depositPosition, loanPosition])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group])
          .with('balanceFiat', '50')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          excludeDust: true,
        });

        expect(result.positionBalances).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].items).toHaveLength(2);
        expect(result.positionBalances[0].groups[0].items[0].balanceFiat).toBe(
          '100',
        );
        expect(result.positionBalances[0].groups[0].items[1].balanceFiat).toBe(
          '-50',
        );
        expect(result.positionBalances[0].balanceFiat).toBe('50');
      });

      it('should remove empty groups after filtering', async () => {
        const chain1Position = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '1').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '100')
          .build();
        const chain10Position = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '10').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '50')
          .build();

        const group1 = appPositionGroupBuilder()
          .with('name', 'Group 1')
          .with('items', [chain1Position])
          .build();
        const group2 = appPositionGroupBuilder()
          .with('name', 'Group 2')
          .with('items', [chain10Position])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group1, group2])
          .with('balanceFiat', '150')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.positionBalances).toHaveLength(1);
        expect(result.positionBalances[0].groups).toHaveLength(1);
        expect(result.positionBalances[0].groups[0].name).toBe('Group 1');
      });

      it('should remove apps when all groups are empty after filtering', async () => {
        const chain10Position = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '10').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '50')
          .build();

        const group = appPositionGroupBuilder()
          .with('name', 'Group 1')
          .with('items', [chain10Position])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group])
          .with('balanceFiat', '50')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.positionBalances).toHaveLength(0);
        expect(result.totalPositionsBalanceFiat).toBe('0');
      });

      it('should recalculate position totals after filtering groups', async () => {
        const chain1Position1 = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '1').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '100')
          .build();
        const chain1Position2 = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '1').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '50')
          .build();
        const chain10Position = appPositionBuilder()
          .with('tokenInfo', {
            ...tokenInfoBuilder().with('chainId', '10').build(),
            type: 'ERC20' as const,
          })
          .with('balanceFiat', '75')
          .build();

        const group1 = appPositionGroupBuilder()
          .with('name', 'Group 1')
          .with('items', [chain1Position1, chain1Position2])
          .build();
        const group2 = appPositionGroupBuilder()
          .with('name', 'Group 2')
          .with('items', [chain10Position])
          .build();

        const appBalance = appBalanceBuilder()
          .with('groups', [group1, group2])
          .with('balanceFiat', '225')
          .build();

        const portfolio = portfolioBuilder()
          .with('tokenBalances', [])
          .with('positionBalances', [appBalance])
          .with('totalBalanceFiat', '225')
          .with('totalTokenBalanceFiat', '0')
          .with('totalPositionsBalanceFiat', '225')
          .build();

        mockCacheService.hGet.mockResolvedValue(null);
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolio({
          address,
          fiatCode,
          chainIds: ['1'],
        });

        expect(result.totalPositionsBalanceFiat).toBe('150');
        expect(result.totalBalanceFiat).toBe('150');
        expect(result.positionBalances[0].balanceFiat).toBe('150');
      });
    });

    describe('clearZerionCaches', () => {
      it('invalidates all Zerion caches for the address', async () => {
        await repository.clearZerionCaches({ address });

        expect(mockZerionCache.invalidate).toHaveBeenCalledWith(
          address,
          'refresh',
        );
      });
    });

    describe('getClearedAt', () => {
      it('returns the time the caches were last cleared', async () => {
        const clearedAt = faker.date.recent().getTime();
        mockCacheService.getCounter.mockResolvedValue(clearedAt);

        const result = await repository.getClearedAt({ address });

        expect(result).toBe(clearedAt);
        expect(mockCacheService.getCounter).toHaveBeenCalledWith(
          CacheRouter.getPortfolioClearedAtCacheKey({ address }),
        );
      });

      it.each([
        ['null', null],
        ['0, as Redis reads a missing key', 0],
      ])('returns null when the key reads %s', async (_, value) => {
        mockCacheService.getCounter.mockResolvedValue(value);

        const result = await repository.getClearedAt({ address });

        expect(result).toBeNull();
      });
    });
  });

  describe('getPortfolioSnapshot', () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const args = {
      address,
      fiatCode: faker.helpers.arrayElement(Object.keys(dustThresholds)),
      trusted: faker.datatype.boolean(),
      isTestnet: faker.datatype.boolean(),
    };
    const cacheDir = CacheRouter.getPortfolioCacheDir(args);

    it('returns a cached snapshot without calling Zerion', async () => {
      const portfolio = portfolioBuilder().build();
      const fetchedAt = faker.date.recent().getTime();
      const expiresAt = fetchedAt + defaultCacheTtl * 1_000;
      mockCacheService.hGet.mockResolvedValue(
        JSON.stringify({ ...portfolio, fetchedAt, expiresAt }),
      );

      const result = await repository.getPortfolioSnapshot(args);

      expect(mockCacheService.hGet).toHaveBeenCalledWith(cacheDir);
      expect(result.fetchedAt).toBe(fetchedAt);
      expect(result.expiresAt).toBe(expiresAt);
      expect(mockPortfolioApi.getPortfolio).not.toHaveBeenCalled();
    });

    it('fetches and caches the snapshot with its times on a miss', async () => {
      const portfolio = portfolioBuilder().build();
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));
      const before = Date.now();

      const result = await repository.getPortfolioSnapshot(args);

      const after = Date.now();
      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledWith({
        address,
        fiatCode: args.fiatCode,
        isTestnet: args.isTestnet,
        sync: undefined,
      });
      expect(result.fetchedAt).toBeGreaterThanOrEqual(before);
      expect(result.fetchedAt).toBeLessThanOrEqual(after);
      expect(result.expiresAt).toBe(result.fetchedAt + defaultCacheTtl * 1_000);
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDir,
        JSON.stringify({
          ...PortfolioSchema.parse(portfolio),
          fetchedAt: result.fetchedAt,
          expiresAt: result.expiresAt,
        }),
        defaultCacheTtl,
        undefined,
      );
    });

    it('keeps a snapshot fetched just after a clear only until the settle window ends', async () => {
      const clearedAt =
        Date.now() -
        faker.number.int({ min: 1, max: afterTransactionTtlSeconds - 5 }) *
          1_000;
      mockCacheService.getCounter.mockResolvedValue(clearedAt);
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );

      const result = await repository.getPortfolioSnapshot(args);

      expect(mockCacheService.getCounter).toHaveBeenCalledWith(
        CacheRouter.getPortfolioClearedAtCacheKey({ address }),
      );
      expect(result.expiresAt).toBe(
        clearedAt + afterTransactionTtlSeconds * 1_000,
      );
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDir,
        expect.any(String),
        Math.ceil((result.expiresAt - result.fetchedAt) / 1_000),
        0,
      );
    });

    it('keeps the full TTL once the settle window is over', async () => {
      mockCacheService.getCounter.mockResolvedValue(
        Date.now() -
          (afterTransactionTtlSeconds +
            faker.number.int({ min: 1, max: 600 })) *
            1_000,
      );
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );

      const result = await repository.getPortfolioSnapshot(args);

      expect(result.expiresAt).toBe(result.fetchedAt + defaultCacheTtl * 1_000);
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDir,
        expect.any(String),
        defaultCacheTtl,
        undefined,
      );
    });

    it('shares one Zerion call between concurrent misses for the same entry', async () => {
      const portfolio = portfolioBuilder().build();
      mockCacheService.hGet.mockResolvedValue(null);
      let resolveFetch: (
        value: Awaited<ReturnType<IPortfolioApi['getPortfolio']>>,
      ) => void = () => {};
      mockPortfolioApi.getPortfolio.mockReturnValue(
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      );

      const reads = Promise.all([
        repository.getPortfolioSnapshot(args),
        repository.getPortfolioSnapshot(args),
        repository.getPortfolio({ ...args, chainIds: undefined }),
      ]);
      await vi.waitFor(() =>
        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1),
      );
      resolveFetch(rawify(portfolio));
      const [first, second] = await reads;

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
      expect(second.fetchedAt).toBe(first.fetchedAt);
    });

    it.each([
      [
        'another address',
        { address: getAddress(faker.finance.ethereumAddress()) },
      ],
      ['another currency', { fiatCode: `${args.fiatCode}X` }],
    ])('does not share a call with %s', async (_, other) => {
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );

      await Promise.all([
        repository.getPortfolio(args),
        repository.getPortfolio({ ...args, ...other }),
      ]);

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(2);
    });

    it('shares one Zerion call between sync and plain reads of the same entry', async () => {
      mockCacheService.hGet.mockResolvedValue(null);
      let resolveFetch: (
        value: Awaited<ReturnType<IPortfolioApi['getPortfolio']>>,
      ) => void = () => {};
      mockPortfolioApi.getPortfolio.mockReturnValue(
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
      );

      const reads = Promise.all([
        repository.getPortfolio({ ...args, sync: true }),
        repository.getPortfolio(args),
        repository.getPortfolio({ ...args, sync: true }),
      ]);
      await vi.waitFor(() =>
        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1),
      );
      resolveFetch(rawify(portfolioBuilder().build()));
      await reads;

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
    });

    describe('fresh', () => {
      it('fetches even when the entry is cached', async () => {
        const cached = portfolioBuilder().build();
        const fetchedAt = faker.date.recent().getTime();
        mockCacheService.hGet.mockResolvedValue(
          JSON.stringify({
            ...cached,
            fetchedAt,
            expiresAt: fetchedAt + defaultCacheTtl * 1_000,
          }),
        );
        const fresh = portfolioBuilder().build();
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(fresh));
        const before = Date.now();

        const result = await repository.getPortfolioSnapshot({
          ...args,
          fresh: true,
        });

        expect(mockCacheService.hGet).not.toHaveBeenCalled();
        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
        expect(result.fetchedAt).toBeGreaterThanOrEqual(before);
      });

      it('replaces the cached entry with what it fetched', async () => {
        const fetchedAt = faker.date.recent().getTime();
        mockCacheService.hGet.mockResolvedValue(
          JSON.stringify({
            ...portfolioBuilder().build(),
            fetchedAt,
            expiresAt: fetchedAt + defaultCacheTtl * 1_000,
          }),
        );
        const portfolio = portfolioBuilder().build();
        mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

        const result = await repository.getPortfolioSnapshot({
          ...args,
          fresh: true,
        });

        expect(mockCacheService.hSet).toHaveBeenCalledWith(
          cacheDir,
          JSON.stringify({
            ...PortfolioSchema.parse(portfolio),
            fetchedAt: result.fetchedAt,
            expiresAt: result.expiresAt,
          }),
          defaultCacheTtl,
          undefined,
        );
      });

      it('does not join a fetch that started before it', async () => {
        mockCacheService.hGet.mockResolvedValue(null);
        let resolveEarlier: (
          value: Awaited<ReturnType<IPortfolioApi['getPortfolio']>>,
        ) => void = () => {};
        mockPortfolioApi.getPortfolio.mockReturnValueOnce(
          new Promise((resolve) => {
            resolveEarlier = resolve;
          }),
        );
        mockPortfolioApi.getPortfolio.mockResolvedValueOnce(
          rawify(portfolioBuilder().build()),
        );

        const earlier = repository.getPortfolioSnapshot(args);
        await vi.waitFor(() =>
          expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1),
        );
        // Resolves while the earlier fetch is still pending.
        await repository.getPortfolioSnapshot({ ...args, fresh: true });
        resolveEarlier(rawify(portfolioBuilder().build()));
        await earlier;

        expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(2);
      });

      it('keeps its result cached when an earlier fetch finishes after it', async () => {
        mockCacheService.hGet.mockResolvedValue(null);
        let resolveEarlier: (
          value: Awaited<ReturnType<IPortfolioApi['getPortfolio']>>,
        ) => void = () => {};
        mockPortfolioApi.getPortfolio.mockReturnValueOnce(
          new Promise((resolve) => {
            resolveEarlier = resolve;
          }),
        );
        const fresh = portfolioBuilder().build();
        mockPortfolioApi.getPortfolio.mockResolvedValueOnce(rawify(fresh));

        const earlier = repository.getPortfolioSnapshot(args);
        await vi.waitFor(() =>
          expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1),
        );
        const result = await repository.getPortfolioSnapshot({
          ...args,
          fresh: true,
        });
        resolveEarlier(rawify(portfolioBuilder().build()));
        await earlier;

        expect(mockCacheService.hSet).toHaveBeenCalledTimes(1);
        expect(mockCacheService.hSet).toHaveBeenCalledWith(
          cacheDir,
          JSON.stringify({
            ...PortfolioSchema.parse(fresh),
            fetchedAt: result.fetchedAt,
            expiresAt: result.expiresAt,
          }),
          defaultCacheTtl,
          undefined,
        );
      });
    });

    it('fetches again once the shared call has settled', async () => {
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );

      await repository.getPortfolioSnapshot(args);
      await repository.getPortfolioSnapshot(args);

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(2);
    });

    it('gives every concurrent reader the error and retries on the next miss', async () => {
      mockCacheService.hGet.mockResolvedValue(null);
      const error = new Error(faker.lorem.sentence());
      mockPortfolioApi.getPortfolio.mockRejectedValueOnce(error);

      const results = await Promise.allSettled([
        repository.getPortfolioSnapshot(args),
        repository.getPortfolioSnapshot(args),
      ]);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );
      await repository.getPortfolioSnapshot(args);

      expect(results).toEqual([
        { status: 'rejected', reason: error },
        { status: 'rejected', reason: error },
      ]);
      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(2);
    });

    it('keeps the full TTL, with jitter, when the window outlasts it', async () => {
      // The default setup: a 10 s TTL against a 120 s window
      const shortTtl = faker.number.int({
        min: 1,
        max: afterTransactionTtlSeconds - 6,
      });
      mockConfigService.getOrThrow.mockImplementation((key: string) => {
        if (key === 'portfolio.cache.ttlSeconds') {
          return shortTtl;
        }
        if (key === 'portfolio.cache.afterTransactionTtlSeconds') {
          return afterTransactionTtlSeconds;
        }
        if (key === 'portfolio.filters.dustThresholds') {
          return dustThresholds;
        }
        throw new Error(`Unexpected config key: ${key}`);
      });
      const shortTtlRepository = new PortfolioRepository(
        mockPortfolioApi,
        mockCacheService,
        mockConfigService,
        mockZerionCache,
      );
      mockCacheService.getCounter.mockResolvedValue(
        Date.now() - faker.number.int({ min: 0, max: 4 }) * 1_000,
      );
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(
        rawify(portfolioBuilder().build()),
      );

      const result = await shortTtlRepository.getPortfolioSnapshot(args);

      expect(result.expiresAt).toBe(result.fetchedAt + shortTtl * 1_000);
      expect(mockCacheService.hSet).toHaveBeenCalledWith(
        cacheDir,
        expect.any(String),
        shortTtl,
        undefined,
      );
    });

    it('stores the snapshot in the entry GET /v1/portfolio reads', async () => {
      const portfolio = portfolioBuilder().build();
      let stored: string | null = null;
      mockCacheService.hGet.mockImplementation(() => Promise.resolve(stored));
      mockCacheService.hSet.mockImplementation((_, value) => {
        stored = value;
        return Promise.resolve();
      });
      mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

      const untrusted = { ...args, trusted: false };
      await repository.getPortfolioSnapshot(untrusted);
      const fromAssets = await repository.getPortfolio(untrusted);

      expect(fromAssets).toEqual(portfolio);
      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
    });

    it('shares one entry and one Zerion call between trusted and untrusted reads', async () => {
      const portfolio = portfolioBuilder().build();
      let stored: string | null = null;
      mockCacheService.hGet.mockImplementation(() => Promise.resolve(stored));
      mockCacheService.hSet.mockImplementation((_, value) => {
        stored = value;
        return Promise.resolve();
      });
      mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

      await repository.getPortfolioSnapshot({ ...args, trusted: true });
      await repository.getPortfolioSnapshot({ ...args, trusted: false });
      await repository.getPortfolio({ ...args, trusted: true });

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
      expect(
        new Set(mockCacheService.hGet.mock.calls.map(([dir]) => dir.field))
          .size,
      ).toBe(1);
    });

    it('refetches an entry cached before snapshots carried timestamps', async () => {
      const portfolio = portfolioBuilder().build();
      mockCacheService.hGet.mockResolvedValue(JSON.stringify(portfolio));
      mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

      const result = await repository.getPortfolioSnapshot(args);

      expect(mockPortfolioApi.getPortfolio).toHaveBeenCalledTimes(1);
      expect(PortfolioSnapshotSchema.safeParse(result).success).toBe(true);
    });

    it('drops untrusted tokens and dust when trusted, like GET /v1/portfolio', async () => {
      const trusted = tokenBalanceBuilder()
        .with('tokenInfo', tokenInfoBuilder().with('trusted', true).build())
        .with('balanceFiat', '100')
        .build();
      const untrusted = tokenBalanceBuilder()
        .with('tokenInfo', tokenInfoBuilder().with('trusted', false).build())
        .with('balanceFiat', '50')
        .build();
      const dust = tokenBalanceBuilder()
        .with('tokenInfo', tokenInfoBuilder().with('trusted', true).build())
        .with('balanceFiat', '0.0001')
        .build();
      const portfolio = portfolioBuilder()
        .with('tokenBalances', [trusted, untrusted, dust])
        .with('positionBalances', [])
        .build();
      mockCacheService.hGet.mockResolvedValue(null);
      mockPortfolioApi.getPortfolio.mockResolvedValue(rawify(portfolio));

      const result = await repository.getPortfolioSnapshot({
        ...args,
        fiatCode: 'USD',
        trusted: true,
      });

      expect(result.tokenBalances).toEqual([trusted]);
      expect(result.totalBalanceFiat).toBe('100');
    });
  });
});
