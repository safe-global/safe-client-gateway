// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import {
  zerionAttributesBuilder,
  zerionBalanceBuilder,
  zerionFungibleInfoBuilder,
  zerionImplementationBuilder,
} from '#/modules/balances/datasources/entities/__tests__/zerion-balance.entity.builder';
import type { ZerionBalance } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import { ZerionPortfolioApi } from '#/modules/portfolio/datasources/zerion-portfolio-api.service';
import { PortfolioSchema } from '#/modules/portfolio/domain/entities/portfolio.entity';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import type { ZerionChainMappingService } from '#/modules/zerion/datasources/zerion-chain-mapping.service';
import { rawify } from '#/validation/entities/raw.entity';

describe('ZerionPortfolioApi', () => {
  let service: ZerionPortfolioApi;
  let fakeConfigurationService: FakeConfigurationService;

  const zerionApiKey = faker.string.sample();
  const zerionBaseUri = faker.internet.url({ appendSlash: false });
  const supportedFiatCodes = ['USD', 'EUR'];

  const mockNetworkService = vi.mocked({
    get: vi.fn(),
    post: vi.fn(),
    postForm: vi.fn(),
    delete: vi.fn(),
  } as MockedObject<INetworkService>);

  const mockHttpErrorFactory = vi.mocked({
    from: vi.fn(),
  } as MockedObject<HttpErrorFactory>);

  const mockLoggingService = vi.mocked({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as MockedObject<ILoggingService>);

  const mockCacheService = vi.mocked({
    hGet: vi.fn(),
    hSet: vi.fn(),
    deleteByKey: vi.fn(),
  } as MockedObject<ICacheService>);

  const mockChainMappingService = vi.mocked({
    getNetworkFromChainId: vi.fn(),
    getChainIdFromNetwork: vi.fn(),
  } as MockedObject<ZerionChainMappingService>);

  beforeEach(() => {
    vi.resetAllMocks();
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set(
      'balances.providers.zerion.assetsApiKey',
      zerionApiKey,
    );
    fakeConfigurationService.set(
      'balances.providers.zerion.baseUri',
      zerionBaseUri,
    );
    fakeConfigurationService.set(
      'balances.providers.zerion.currencies',
      supportedFiatCodes,
    );
    fakeConfigurationService.set('features.zerionTestnets', false);

    service = new ZerionPortfolioApi(
      mockNetworkService,
      fakeConfigurationService as IConfigurationService,
      mockHttpErrorFactory,
      mockLoggingService,
      mockCacheService,
      mockChainMappingService,
    );
  });

  describe('getPortfolio', () => {
    it('returns an empty portfolio and calls no upstream for testnet chains', async () => {
      const address = getAddress(faker.finance.ethereumAddress());

      const portfolio = await service.getPortfolio({
        address,
        fiatCode: 'USD',
        isTestnet: true,
      });

      expect(portfolio).toMatchObject({
        totalBalanceFiat: '0',
        tokenBalances: [],
        positionBalances: [],
      });
      expect(mockNetworkService.get).not.toHaveBeenCalled();
    });

    it('fetches testnet chains from Zerion when testnets are enabled', async () => {
      fakeConfigurationService.set('features.zerionTestnets', true);
      service = new ZerionPortfolioApi(
        mockNetworkService,
        fakeConfigurationService as IConfigurationService,
        mockHttpErrorFactory,
        mockLoggingService,
        mockCacheService,
        mockChainMappingService,
      );
      const address = getAddress(faker.finance.ethereumAddress());
      mockNetworkService.get.mockResolvedValue({
        data: rawify({ data: [] }),
        status: 200,
      });

      await service.getPortfolio({ address, fiatCode: 'USD', isTestnet: true });

      expect(mockNetworkService.get).toHaveBeenCalledWith({
        url: `${zerionBaseUri}/v1/wallets/${address}/positions/`,
        networkRequest: expect.objectContaining({
          headers: expect.objectContaining({ 'X-Env': 'testnet' }),
        }),
      });
    });

    it('should log portfolio request failures without the API key', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const fiatCode = 'USD';
      const sourceError = new NetworkResponseError(
        new URL(`${zerionBaseUri}/v1/wallets/${address}/positions/`),
        new Response(null, { status: 401, statusText: 'Unauthorized' }),
        {
          errors: [
            {
              code: 'unauthorized',
              title: 'Unauthorized',
              detail: 'Invalid Zerion API key',
            },
          ],
        },
      );
      const dataSourceError = new DataSourceError('Unauthorized', 401);
      mockNetworkService.get.mockRejectedValue(sourceError);
      mockHttpErrorFactory.from.mockReturnValue(dataSourceError);

      await expect(
        service.getPortfolio({
          address,
          fiatCode,
          isTestnet: false,
          sync: true,
        }),
      ).rejects.toBe(dataSourceError);

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: LogType.PortfolioRequestError,
        source: 'ZerionPortfolioApi',
        event: 'Portfolio request failed',
        safeAddress: address,
        fiatCode,
        sync: true,
        isTestnet: false,
        request_status: 401,
        detail: 'Invalid Zerion API key',
      });
      expect(
        JSON.stringify(mockLoggingService.error.mock.calls[0][0]),
      ).not.toContain(zerionApiKey);
      expect(
        JSON.stringify(mockLoggingService.error.mock.calls[0][0]),
      ).not.toContain('Authorization');
    });

    describe('fungible ID', () => {
      const network = faker.string.alpha(8);
      const chainId = faker.string.numeric(3);

      function zerionPosition(args: {
        type: ZerionBalance['attributes']['position_type'];
        fungibleId: string | null;
      }): ZerionBalance {
        return zerionBalanceBuilder()
          .with(
            'attributes',
            zerionAttributesBuilder()
              .with('position_type', args.type)
              .with('flags', { displayable: true, is_trash: false })
              .with(
                'fungible_info',
                zerionFungibleInfoBuilder()
                  .with('implementations', [
                    zerionImplementationBuilder()
                      .with('chain_id', network)
                      .build(),
                  ])
                  .build(),
              )
              .build(),
          )
          .with('relationships', {
            chain: { data: { type: 'chains', id: network } },
            ...(args.fungibleId !== null && {
              fungible: { data: { id: args.fungibleId } },
            }),
          })
          .build();
      }

      async function getPortfolio(positions: Array<ZerionBalance>) {
        mockChainMappingService.getChainIdFromNetwork.mockResolvedValue(
          chainId,
        );
        mockNetworkService.get.mockResolvedValue({
          data: rawify({ data: positions }),
          status: 200,
        });
        return PortfolioSchema.parse(
          await service.getPortfolio({
            address: getAddress(faker.finance.ethereumAddress()),
            fiatCode: 'USD',
          }),
        );
      }

      it('takes the fungible ID of a token from its fungible relationship', async () => {
        const fungibleId = faker.finance.ethereumAddress().toLowerCase();

        const portfolio = await getPortfolio([
          zerionPosition({ type: PositionType.wallet, fungibleId }),
        ]);

        expect(portfolio.tokenBalances).toHaveLength(1);
        expect(portfolio.tokenBalances[0].tokenInfo.fungibleId).toBe(
          fungibleId,
        );
      });

      it('takes the fungible ID of a position from its fungible relationship', async () => {
        const fungibleId = faker.finance.ethereumAddress().toLowerCase();

        const portfolio = await getPortfolio([
          zerionPosition({ type: PositionType.deposit, fungibleId }),
        ]);

        const [item] = portfolio.positionBalances.flatMap((app) =>
          app.groups.flatMap(({ items }) => items),
        );
        expect(item.tokenInfo.fungibleId).toBe(fungibleId);
      });

      it('leaves the fungible ID null when Zerion sends no fungible relationship', async () => {
        const portfolio = await getPortfolio([
          zerionPosition({ type: PositionType.wallet, fungibleId: null }),
        ]);

        expect(portfolio.tokenBalances).toHaveLength(1);
        expect(portfolio.tokenBalances[0].tokenInfo.fungibleId).toBeNull();
      });
    });

    it('always asks Zerion for non-trash positions only', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      mockNetworkService.get.mockResolvedValue({
        data: rawify({ data: [] }),
        status: 200,
      });

      await service.getPortfolio({ address, fiatCode: 'USD' });

      expect(mockNetworkService.get).toHaveBeenCalledWith({
        url: `${zerionBaseUri}/v1/wallets/${address}/positions/`,
        networkRequest: expect.objectContaining({
          params: expect.objectContaining({
            'filter[trash]': 'only_non_trash',
          }),
        }),
      });
    });
  });
});
