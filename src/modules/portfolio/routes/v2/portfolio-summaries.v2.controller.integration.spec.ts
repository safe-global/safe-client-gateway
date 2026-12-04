// SPDX-License-Identifier: FSL-1.1-MIT
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Address, getAddress, numberToHex } from 'viem';
import type { Mock, MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { getNumberString } from '#/domain/common/utils/utils';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import {
  zerionAttributesBuilder,
  zerionBalanceBuilder,
  zerionFungibleInfoBuilder,
  zerionImplementationBuilder,
} from '#/modules/balances/datasources/entities/__tests__/zerion-balance.entity.builder';
import type { ZerionBalance } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { sumDecimalStrings } from '#/modules/portfolio/domain/portfolio-totals';
import {
  PositionType,
  type PositionTypes,
} from '#/modules/positions/domain/entities/position-type.entity';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { rawify } from '#/validation/entities/raw.entity';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const [firstNetwork, secondNetwork] = faker.helpers.uniqueArray(
  () => faker.string.alpha({ length: 12, casing: 'lower' }),
  2,
);
const [firstChainId, secondChainId] = faker.helpers.uniqueArray(
  () => faker.number.int({ min: 1, max: 1_000_000 }),
  2,
);
const networks = {
  [firstNetwork]: firstChainId,
  [secondNetwork]: secondChainId,
};

/** Zerion's chain list keyed by network name, as served by GET /v1/chains. */
const zerionChainsResponse = {
  data: Object.entries(networks).map(([id, chainId]) => ({
    type: 'chain',
    id,
    attributes: { external_id: numberToHex(chainId), name: id, icon: null },
  })),
};

const zerionRow = (
  network: string,
  value: number,
  options: { isTrash?: boolean; type?: (typeof PositionTypes)[number] } = {},
): ZerionBalance =>
  zerionBalanceBuilder()
    .with(
      'attributes',
      zerionAttributesBuilder()
        .with('value', value)
        .with('position_type', options.type ?? PositionType.wallet)
        .with('flags', {
          displayable: true,
          is_trash: options.isTrash ?? false,
        })
        .with(
          'fungible_info',
          zerionFungibleInfoBuilder()
            .with('implementations', [
              zerionImplementationBuilder().with('chain_id', network).build(),
            ])
            .build(),
        )
        .build(),
    )
    .with('relationships', { chain: { data: { type: 'chains', id: network } } })
    .build();

describe('PortfolioSummariesV2Controller', () => {
  let app: INestApplication<Server>;
  let networkService: MockedObject<INetworkService>;
  let safeConfigUrl: string;
  let queueBaseUri: string;
  let zerionBaseUri: string;
  let currencies: Array<string>;
  let ttlSeconds: number;
  const rateLimitMax = faker.number.int({ min: 3, max: 5 });

  // Above the dust threshold of the test configuration.
  const fiat = (): number => faker.number.int({ min: 1_000, max: 100_000 });

  beforeEach(async () => {
    const defaultConfiguration = configuration();
    const moduleFixture = await createTestModule({
      config: () => ({
        ...defaultConfiguration,
        features: {
          ...defaultConfiguration.features,
          zerion: true,
          safesPortfolioSnapshot: true,
        },
        mappings: {
          ...defaultConfiguration.mappings,
          safe: { ...defaultConfiguration.mappings.safe, maxOverviews: 10 },
        },
        portfolio: {
          ...defaultConfiguration.portfolio,
          summaries: {
            rateLimit: {
              max: rateLimitMax,
              windowSeconds: faker.number.int({ min: 60, max: 120 }),
            },
          },
        },
      }),
    });
    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');
    zerionBaseUri = configurationService.getOrThrow(
      'balances.providers.zerion.baseUri',
    );
    currencies = configurationService.getOrThrow(
      'balances.providers.zerion.currencies',
    );
    ttlSeconds = configurationService.getOrThrow('portfolio.cache.ttlSeconds');
    networkService = moduleFixture.get(NetworkService);
    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app.close();
  });

  const mockUpstreams = (args: {
    chains: Array<Chain>;
    address: Address;
    rows: Array<ZerionBalance>;
  }): Mock<() => void> => {
    const getPositions = vi.fn<() => void>();
    networkService.get.mockImplementation(({ url, networkRequest }) => {
      const chain = args.chains.find(
        ({ chainId, transactionService }) =>
          url === `${safeConfigUrl}/api/v1/chains/${chainId}` ||
          url === `${transactionService}/api/v1/safes/${args.address}/`,
      );
      if (chain && url.startsWith(safeConfigUrl)) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (chain) {
        const safe = safeBuilder().with('address', args.address).build();
        return Promise.resolve({ data: rawify(safe), status: 200 });
      }
      const queueOf = args.chains.find(
        ({ chainId }) =>
          url === `${queueBaseUri}/api/v1/multisig-transactions/queue` &&
          networkRequest?.params?.safes === `${args.address}:${chainId}`,
      );
      if (queueOf) {
        return Promise.resolve({
          data: rawify(pageBuilder().with('results', []).build()),
          status: 200,
        });
      }
      if (url === `${zerionBaseUri}/v1/chains`) {
        return Promise.resolve({
          data: rawify(zerionChainsResponse),
          status: 200,
        });
      }
      if (url === `${zerionBaseUri}/v1/wallets/${args.address}/positions/`) {
        getPositions();
        return Promise.resolve({
          data: rawify({ data: args.rows }),
          status: 200,
        });
      }
      return Promise.reject(new Error(`No matching rule for url: ${url}`));
    });
    return getPositions;
  };

  it('values each chain of a Safe from one cached, trusted Zerion /positions call', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const chains = Object.values(networks).map((chainId) =>
      chainBuilder()
        .with('chainId', String(chainId))
        .with('isTestnet', false)
        .build(),
    );
    const [onFirst, onSecond] = [fiat(), fiat()];
    const getPositions = mockUpstreams({
      chains,
      address,
      rows: [
        zerionRow(firstNetwork, onFirst),
        zerionRow(secondNetwork, onSecond),
      ],
    });
    const query = {
      safes: chains.map(({ chainId }) => `${chainId}:${address}`).join(','),
      currency: faker.helpers.arrayElement(currencies).toLowerCase(),
    };

    for (let i = 0; i < 2; i++) {
      await request(app.getHttpServer())
        .get('/v2/portfolio/summaries')
        .query(query)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              chainId: String(firstChainId),
              address,
              fiatTotal: getNumberString(onFirst),
              source: 'zerion',
              snapshot: {
                fiatTotal: sumDecimalStrings([
                  getNumberString(onFirst),
                  getNumberString(onSecond),
                ]),
                fiatTotalByChain: {
                  [firstChainId]: getNumberString(onFirst),
                  [secondChainId]: getNumberString(onSecond),
                },
                fiatTotalByType: {
                  wallet: sumDecimalStrings([
                    getNumberString(onFirst),
                    getNumberString(onSecond),
                  ]),
                },
                updatedAt: expect.stringMatching(ISO_DATE),
                expiresAt: expect.stringMatching(ISO_DATE),
              },
            },
            {
              chainId: String(secondChainId),
              address,
              fiatTotal: getNumberString(onSecond),
              source: 'zerion',
            },
          ]),
        )
        .expect(({ body: [{ snapshot }] }) =>
          expect(
            Date.parse(snapshot.expiresAt) - Date.parse(snapshot.updatedAt),
          ).toBe(ttlSeconds * 1_000),
        );
    }

    expect(getPositions).toHaveBeenCalledTimes(1);
    expect(networkService.get).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${zerionBaseUri}/v1/wallets/${address}/positions/`,
        networkRequest: expect.objectContaining({
          params: expect.objectContaining({
            'filter[trash]': 'only_non_trash',
          }),
        }),
      }),
    );
  });

  it('makes one Zerion call for trusted=true, trusted=false and the GET /v2/safes default', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const chain = chainBuilder()
      .with('chainId', String(firstChainId))
      .with('isTestnet', false)
      .build();
    const value = fiat();
    const getPositions = mockUpstreams({
      chains: [chain],
      address,
      rows: [zerionRow(firstNetwork, value)],
    });
    const safes = `${chain.chainId}:${address}`;
    const currency = faker.helpers.arrayElement(currencies);
    const fiatTotal = getNumberString(value);

    for (const trusted of ['true', 'false']) {
      await request(app.getHttpServer())
        .get('/v2/portfolio/summaries')
        .query({ safes, currency, trusted })
        .expect(200)
        .expect(({ body }) => expect(body).toMatchObject([{ fiatTotal }]));
    }
    await request(app.getHttpServer())
      .get('/v2/safes')
      .query({ safes, currency })
      .expect(200)
      .expect(({ body }) => expect(body).toMatchObject([{ fiatTotal }]));

    expect(getPositions).toHaveBeenCalledTimes(1);
    expect(networkService.get).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${zerionBaseUri}/v1/wallets/${address}/positions/`,
        networkRequest: expect.objectContaining({
          params: expect.objectContaining({
            'filter[trash]': 'only_non_trash',
          }),
        }),
      }),
    );
  });

  it.each(['true', 'false'])(
    'matches the totals of GET /v1/portfolio when trusted=%s',
    async (trusted) => {
      const address = getAddress(faker.finance.ethereumAddress());
      const chains = Object.values(networks).map((chainId) =>
        chainBuilder()
          .with('chainId', String(chainId))
          .with('isTestnet', false)
          .build(),
      );
      const amount = (): number =>
        faker.number.float({ min: 1, max: 10_000, fractionDigits: 6 });
      mockUpstreams({
        chains,
        address,
        rows: [
          zerionRow(firstNetwork, amount()),
          zerionRow(firstNetwork, amount(), { type: PositionType.deposit }),
          zerionRow(firstNetwork, amount(), { type: PositionType.loan }),
          zerionRow(firstNetwork, amount(), { isTrash: true }),
          zerionRow(firstNetwork, faker.number.float({ max: 0.09 })),
          zerionRow(secondNetwork, amount()),
          zerionRow(secondNetwork, amount(), { type: PositionType.staked }),
        ],
      });
      const currency = faker.helpers.arrayElement(currencies);
      const getAssetsTotal = async (chainId?: string): Promise<number> => {
        const { body } = await request(app.getHttpServer())
          .get(`/v1/portfolio/${address}`)
          .query({
            fiatCode: currency,
            trusted,
            ...(chainId && { chainIds: chainId }),
          })
          .expect(200);
        return Number(body.totalBalanceFiat);
      };

      const { body: summaries } = await request(app.getHttpServer())
        .get('/v2/portfolio/summaries')
        .query({
          safes: chains.map(({ chainId }) => `${chainId}:${address}`).join(','),
          currency,
          trusted,
        })
        .expect(200);

      expect(summaries).toHaveLength(chains.length);
      for (const summary of summaries) {
        expect(Number(summary.fiatTotal)).toBeCloseTo(
          await getAssetsTotal(summary.chainId),
          6,
        );
      }
      expect(Number(summaries[0].snapshot.fiatTotal)).toBeCloseTo(
        await getAssetsTotal(chains.map(({ chainId }) => chainId).join(',')),
        6,
      );
    },
  );

  it('gives GET /v2/safes the same per-chain totals from the same Zerion call', async () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const chains = Object.values(networks).map((chainId) =>
      chainBuilder()
        .with('chainId', String(chainId))
        .with('isTestnet', false)
        .build(),
    );
    const getPositions = mockUpstreams({
      chains,
      address,
      rows: [
        zerionRow(firstNetwork, fiat()),
        zerionRow(firstNetwork, fiat(), { type: PositionType.deposit }),
        zerionRow(secondNetwork, fiat()),
      ],
    });
    const query = {
      safes: chains.map(({ chainId }) => `${chainId}:${address}`).join(','),
      currency: faker.helpers.arrayElement(currencies),
      trusted: String(faker.datatype.boolean()),
    };

    const { body: summaries } = await request(app.getHttpServer())
      .get('/v2/portfolio/summaries')
      .query(query)
      .expect(200);
    const { body: overviews } = await request(app.getHttpServer())
      .get('/v2/safes')
      .query(query)
      .expect(200);

    expect(summaries).toHaveLength(chains.length);
    expect(overviews).toHaveLength(chains.length);
    for (const summary of summaries) {
      expect(overviews).toContainEqual(
        expect.objectContaining({
          chainId: summary.chainId,
          fiatTotal: summary.fiatTotal,
        }),
      );
    }
    expect(getPositions).toHaveBeenCalledTimes(1);
    expect(networkService.get).not.toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${zerionBaseUri}/v1/wallets/${address}/portfolio`,
      }),
    );
  });

  it('rejects a trusted value that is not a boolean', async () => {
    await request(app.getHttpServer())
      .get('/v2/portfolio/summaries')
      .query({
        safes: `${firstChainId}:${getAddress(faker.finance.ethereumAddress())}`,
        currency: faker.helpers.arrayElement(currencies),
        trusted: faker.string.alpha(5),
      })
      .expect(422);

    expect(networkService.get).not.toHaveBeenCalled();
  });

  it('rejects a currency code that is not three letters', async () => {
    await request(app.getHttpServer())
      .get('/v2/portfolio/summaries')
      .query({
        safes: `${firstChainId}:${getAddress(faker.finance.ethereumAddress())}`,
        currency: faker.string.numeric(3),
      })
      .expect(422);

    expect(networkService.get).not.toHaveBeenCalled();
  });

  it('rejects requests over the per-client rate limit', async () => {
    const query = {
      safes: `${firstChainId}:${getAddress(faker.finance.ethereumAddress())}`,
      currency: faker.string.numeric(3),
    };
    for (let i = 0; i < rateLimitMax; i++) {
      await request(app.getHttpServer())
        .get('/v2/portfolio/summaries')
        .query(query)
        .expect(422);
    }

    await request(app.getHttpServer())
      .get('/v2/portfolio/summaries')
      .query(query)
      .expect(429);
  });
});
