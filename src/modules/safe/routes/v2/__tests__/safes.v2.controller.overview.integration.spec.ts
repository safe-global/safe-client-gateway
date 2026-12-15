// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { getAddress, numberToHex } from 'viem';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import {
  zerionAttributesBuilder,
  zerionBalanceBuilder,
  zerionFungibleInfoBuilder,
  zerionImplementationBuilder,
} from '#/modules/balances/datasources/entities/__tests__/zerion-balance.entity.builder';
import type { ZerionBalance } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { balanceTokenBuilder } from '#/modules/balances/domain/entities/__tests__/balance.token.builder';
import { DEFAULT_TOKEN_LIST_FEATURE } from '#/modules/balances/domain/trusted-token-list.helper';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { confirmationBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction-confirmation.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { safeQueueMultisigTransactionFrom } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import { rawify } from '#/validation/entities/raw.entity';

/** Zerion's chain list keyed by network name, as served by GET /v1/chains. */
const zerionChains = (
  chainIds: Record<string, number>,
): { data: Array<Record<string, unknown>> } => ({
  data: Object.entries(chainIds).map(([id, chainId]) => ({
    type: 'chain',
    id,
    attributes: { external_id: numberToHex(chainId), name: id, icon: null },
  })),
});
const rowValues = (count: number): Array<number> =>
  faker.helpers.uniqueArray(
    () => faker.number.int({ min: 1, max: 1_000_000 }),
    count,
  );
const zerionChainsResponse = zerionChains({
  ethereum: 1,
  polygon: 137,
  base: 8453,
});

/** A trusted wallet row of Zerion GET /v1/wallets/{address}/positions/ on the given network. */
const zerionRow = (network: string, value: number): ZerionBalance =>
  zerionBalanceBuilder()
    .with(
      'attributes',
      zerionAttributesBuilder()
        .with('value', value)
        .with('position_type', PositionType.wallet)
        .with('flags', { displayable: true, is_trash: false })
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

describe('Safes V2 Controller Overview', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let queueBaseUri: string;
  let networkService: MockedObject<INetworkService>;
  let pricesProviderUrl: string;
  let zerionBaseUri: string;

  const zerionChainId = '137'; // Polygon - listed by Zerion
  const nonZerionChainId = '10'; // Optimism - not listed by Zerion

  beforeEach(async () => {
    vi.clearAllMocks();

    const testConfiguration: typeof configuration = () => ({
      ...configuration(),
      mappings: {
        ...configuration().mappings,
        safe: {
          maxOverviews: 3,
        },
      },
      features: {
        ...configuration().features,
        zerion: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
    });

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');
    pricesProviderUrl = configurationService.getOrThrow(
      'balances.providers.safe.prices.baseUri',
    );
    zerionBaseUri = configurationService.getOrThrow(
      'balances.providers.zerion.baseUri',
    );
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app?.close();
  });

  describe('GET /v2/safes', () => {
    it('should use balances repository for non-Zerion chains (fallback to v1 logic)', async () => {
      const chain = chainBuilder()
        .with('chainId', nonZerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().with('threshold', 1).build();
      const tokenAddress = faker.finance.ethereumAddress();
      const secondTokenAddress = faker.finance.ethereumAddress();
      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '3000000000000000000')
          .with('token', null)
          .build(),
        balanceBuilder()
          .with('tokenAddress', getAddress(tokenAddress))
          .with('balance', '4000000000000000000')
          .with('token', balanceTokenBuilder().with('decimals', 17).build())
          .build(),
        balanceBuilder()
          .with('tokenAddress', getAddress(secondTokenAddress))
          .with('balance', '3000000000000000000')
          .with('token', balanceTokenBuilder().with('decimals', 17).build())
          .build(),
      ];
      const currency = faker.finance.currencyCode();
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: {
          [currency.toLowerCase()]: 1536.75,
        },
      };
      const tokenPriceProviderResponse = {
        [tokenAddress]: { [currency.toLowerCase()]: 12.5 },
        [secondTokenAddress]: { [currency.toLowerCase()]: 10 },
      };
      const confirmation = confirmationBuilder()
        .with('owner', safeInfo.owners[0])
        .build();
      const multisigTransactions = [
        safeQueueMultisigTransactionFrom(
          multisigTransactionBuilder()
            .with('confirmations', [confirmation])
            .build(),
          chain.chainId,
        ).build(),
        safeQueueMultisigTransactionFrom(
          multisigTransactionBuilder().with('confirmations', []).build(),
          chain.chainId,
        ).build(),
      ];
      const queuedTransactions = pageBuilder()
        .with('results', multisigTransactions)
        .with('count', multisigTransactions.length)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`: {
            return Promise.resolve({
              data: rawify(transactionApiBalancesResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/price`: {
            return Promise.resolve({
              data: rawify(nativeCoinPriceProviderResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/token_price/${chain.pricesProvider.chainName}`: {
            return Promise.resolve({
              data: rawify(tokenPriceProviderResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}&wallet_address=${confirmation.owner}`,
        )
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              address: {
                value: safeInfo.address,
                name: null,
                logoUri: null,
              },
              chainId: chain.chainId,
              threshold: safeInfo.threshold,
              owners: safeInfo.owners.map((owner) => ({
                value: owner,
                name: null,
                logoUri: null,
              })),
              fiatTotal: '5410.25',
              queued: 2,
              awaitingConfirmation: 1,
            },
          ]),
        );

      // Verify balances API was called (not Zerion)
      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`,
        }),
      );
    });

    it.each([
      { hasTokenList: true, expected: true },
      { hasTokenList: false, expected: false },
    ])(
      'defaults trusted to true and sends trusted=$expected to the Transaction Service when the chain has a token list: $hasTokenList',
      async ({ hasTokenList, expected }) => {
        const chain = chainBuilder()
          .with('chainId', nonZerionChainId)
          .with('isTestnet', false)
          .with(
            'features',
            hasTokenList ? [DEFAULT_TOKEN_LIST_FEATURE] : [faker.word.sample()],
          )
          .build();
        const safeInfo = safeBuilder().build();
        const currency = faker.finance.currencyCode();
        const balancesUrl = `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`;
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`:
              return Promise.resolve({ data: rawify(safeInfo), status: 200 });
            case balancesUrl:
              return Promise.resolve({ data: rawify([]), status: 200 });
            case `${chain.transactionService}/api/v2/safes/${safeInfo.address}/multisig-transactions/`:
              return Promise.resolve({
                data: rawify(pageBuilder().with('results', []).build()),
                status: 200,
              });
            case `${zerionBaseUri}/v1/chains`:
              return Promise.resolve({
                data: rawify(zerionChainsResponse),
                status: 200,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(
            `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}`,
          )
          .expect(200);

        expect(networkService.get).toHaveBeenCalledWith(
          expect.objectContaining({
            url: balancesUrl,
            networkRequest: expect.objectContaining({
              params: expect.objectContaining({ trusted: expected }),
            }),
          }),
        );
      },
    );

    it('returns 422 for an invalid trusted', async () => {
      const chainId = faker.string.numeric();
      const address = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${faker.finance.currencyCode()}&safes=${chainId}:${address}&trusted=${faker.word.sample()}`,
        )
        .expect(422);

      expect(networkService.get).not.toHaveBeenCalled();
    });

    it('should value Zerion-listed chains from the portfolio snapshot', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().with('threshold', 2).build();
      const currency = 'USD';
      const [ethereumValue, polygonValue, baseValue] = rowValues(3);

      const zerionPositionsResponse = {
        data: [
          zerionRow('ethereum', ethereumValue),
          zerionRow('polygon', polygonValue),
          zerionRow('base', baseValue),
        ],
      };

      const walletAddress = getAddress(faker.finance.ethereumAddress());
      // A transaction that needs more confirmations (threshold 2, but only 1 confirmation from a different owner)
      const otherOwnerConfirmation = confirmationBuilder().build();
      const multisigTransactions = [
        safeQueueMultisigTransactionFrom(
          multisigTransactionBuilder()
            .with('confirmations', [otherOwnerConfirmation])
            .build(),
          chain.chainId,
        ).build(),
      ];
      const queuedTransactions = pageBuilder()
        .with('results', multisigTransactions)
        .with('count', multisigTransactions.length)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`: {
            return Promise.resolve({
              data: rawify(zerionPositionsResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}&wallet_address=${walletAddress}`,
        )
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              address: {
                value: safeInfo.address,
                name: null,
                logoUri: null,
              },
              chainId: chain.chainId,
              threshold: safeInfo.threshold,
              owners: safeInfo.owners.map((owner) => ({
                value: owner,
                name: null,
                logoUri: null,
              })),
              fiatTotal: String(polygonValue),
              queued: 1,
              awaitingConfirmation: 1,
            },
          ]),
        );

      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`,
        }),
      );
    });

    it('fetches the portfolio snapshot once for a Safe on multiple Zerion chains', async () => {
      const polygonChain = chainBuilder()
        .with('chainId', '137')
        .with('isTestnet', false)
        .build();
      const ethereumChain = chainBuilder()
        .with('chainId', '1')
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();

      const [ethereumValue, polygonValue] = rowValues(2);

      const zerionPositionsResponse = {
        data: [
          zerionRow('ethereum', ethereumValue),
          zerionRow('polygon', polygonValue),
        ],
      };
      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      let portfolioCallCount = 0;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${polygonChain.chainId}`: {
            return Promise.resolve({ data: rawify(polygonChain), status: 200 });
          }
          case `${safeConfigUrl}/api/v1/chains/${ethereumChain.chainId}`: {
            return Promise.resolve({
              data: rawify(ethereumChain),
              status: 200,
            });
          }
          case `${polygonChain.transactionService}/api/v1/safes/${safeInfo.address}/`:
          case `${ethereumChain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`: {
            portfolioCallCount += 1;
            return Promise.resolve({
              data: rawify(zerionPositionsResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=USD&safes=137:${safeInfo.address},1:${safeInfo.address}`,
        )
        .expect(200)
        .expect(({ body }) => {
          expect(body).toHaveLength(2);
          expect(
            body.find((o: { chainId: string }) => o.chainId === '137')
              ?.fiatTotal,
          ).toBe(String(polygonValue));
          expect(
            body.find((o: { chainId: string }) => o.chainId === '1')?.fiatTotal,
          ).toBe(String(ethereumValue));
        });

      // The portfolio is per-wallet: one identity ⇒ exactly one network fetch.
      expect(portfolioCallCount).toBe(1);
    });

    it('should use Safe balances API when the zerion flag is false, even for chains with Zerion chain name', async () => {
      const moduleFixture = await createTestModule({
        config: () => ({
          ...configuration(),
          mappings: { ...configuration().mappings, safe: { maxOverviews: 3 } },
          features: {
            ...configuration().features,
            zerion: false,
          },
        }),
      });
      const testApp: INestApplication<Server> =
        await new TestAppProvider().provide(moduleFixture);
      await initTestApplication(testApp);

      const testSafeConfigUrl = moduleFixture
        .get<IConfigurationService>(IConfigurationService)
        .getOrThrow('safeConfig.baseUri');
      const testPricesProviderUrl = moduleFixture
        .get<IConfigurationService>(IConfigurationService)
        .getOrThrow('balances.providers.safe.prices.baseUri');
      const testQueueBaseUri = moduleFixture
        .get<IConfigurationService>(IConfigurationService)
        .getOrThrow('safeQueueService.baseUri');
      const testNetworkService: MockedObject<INetworkService> =
        moduleFixture.get(NetworkService);

      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();
      const tokenAddress = getAddress(faker.finance.ethereumAddress());

      testNetworkService.get.mockImplementation(({ url }: { url: string }) => {
        if (url === `${testSafeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`
        ) {
          return Promise.resolve({ data: rawify(safeInfo), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`
        ) {
          return Promise.resolve({
            data: rawify([
              balanceBuilder()
                .with('tokenAddress', null)
                .with('balance', '1000000000000000000')
                .with('token', null)
                .build(),
            ]),
            status: 200,
          });
        }
        if (url === `${testPricesProviderUrl}/simple/price`) {
          return Promise.resolve({
            data: rawify({
              [chain.pricesProvider.nativeCoin as string]: { usd: 100 },
            }),
            status: 200,
          });
        }
        if (
          url ===
          `${testPricesProviderUrl}/simple/token_price/${chain.pricesProvider.chainName}`
        ) {
          return Promise.resolve({
            data: rawify({ [tokenAddress]: { usd: 10 } }),
            status: 200,
          });
        }
        if (url === `${testQueueBaseUri}/api/v1/multisig-transactions/queue`) {
          return Promise.resolve({
            data: rawify(
              pageBuilder().with('results', []).with('count', 0).build(),
            ),
            status: 200,
          });
        }
        if (url === `${zerionBaseUri}/v1/chains`) {
          return Promise.resolve({
            data: rawify(zerionChainsResponse),
            status: 200,
          });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(testApp.getHttpServer())
        .get(
          `/v2/safes?currency=USD&safes=${chain.chainId}:${safeInfo.address}`,
        )
        .expect(200);

      // Verify Safe balances API was called (not Zerion)
      expect(testNetworkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`,
        }),
      );

      // Verify the Zerion /positions snapshot was NOT fetched
      expect(testNetworkService.get).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('/positions/'),
        }),
      );

      await testApp.close();
    });

    it('returns awaiting confirmation as null if no wallet address is provided', async () => {
      const chain = chainBuilder()
        .with('chainId', nonZerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();
      const tokenAddress = faker.finance.ethereumAddress();
      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '3000000000000000000')
          .with('token', null)
          .build(),
        balanceBuilder()
          .with('tokenAddress', getAddress(tokenAddress))
          .with('balance', '4000000000000000000')
          .with('token', balanceTokenBuilder().with('decimals', 17).build())
          .build(),
      ];
      const currency = faker.finance.currencyCode();
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: {
          [currency.toLowerCase()]: 1536.75,
        },
      };
      const tokenPriceProviderResponse = {
        [tokenAddress]: { [currency.toLowerCase()]: 12.5 },
      };
      const multisigTransactions = [
        safeQueueMultisigTransactionFrom(
          multisigTransactionBuilder().build(),
          chain.chainId,
        ).build(),
      ];
      const queuedTransactions = pageBuilder()
        .with('results', multisigTransactions)
        .with('count', multisigTransactions.length)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`: {
            return Promise.resolve({
              data: rawify(transactionApiBalancesResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/price`: {
            return Promise.resolve({
              data: rawify(nativeCoinPriceProviderResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/token_price/${chain.pricesProvider.chainName}`: {
            return Promise.resolve({
              data: rawify(tokenPriceProviderResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}`,
        )
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              address: {
                value: safeInfo.address,
              },
              chainId: chain.chainId,
              awaitingConfirmation: null,
            },
          ]),
        );
    });

    it('should limit the amount of overviewed Safes', async () => {
      const chain = chainBuilder()
        .with('chainId', nonZerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo1 = safeBuilder().build();
      const safeInfo2 = safeBuilder().build();
      const safeInfo3 = safeBuilder().build();
      const safeInfo4 = safeBuilder().build(); // This should be excluded

      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '1000000000000000000')
          .with('token', null)
          .build(),
      ];
      const currency = faker.finance.currencyCode();
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: {
          [currency.toLowerCase()]: 100,
        },
      };
      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url.includes('/api/v1/safes/') && url.includes('/balances/')) {
          return Promise.resolve({
            data: rawify(transactionApiBalancesResponse),
            status: 200,
          });
        }
        if (url.includes('/api/v1/safes/')) {
          // Return matching safe info based on address in URL
          if (url.includes(safeInfo1.address)) {
            return Promise.resolve({ data: rawify(safeInfo1), status: 200 });
          }
          if (url.includes(safeInfo2.address)) {
            return Promise.resolve({ data: rawify(safeInfo2), status: 200 });
          }
          if (url.includes(safeInfo3.address)) {
            return Promise.resolve({ data: rawify(safeInfo3), status: 200 });
          }
          if (url.includes(safeInfo4.address)) {
            return Promise.resolve({ data: rawify(safeInfo4), status: 200 });
          }
        }
        if (url === `${pricesProviderUrl}/simple/price`) {
          return Promise.resolve({
            data: rawify(nativeCoinPriceProviderResponse),
            status: 200,
          });
        }
        if (url === `${queueBaseUri}/api/v1/multisig-transactions/queue`) {
          return Promise.resolve({
            data: rawify(queuedTransactions),
            status: 200,
          });
        }
        if (url === `${zerionBaseUri}/v1/chains`) {
          return Promise.resolve({
            data: rawify(zerionChainsResponse),
            status: 200,
          });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo1.address},${chain.chainId}:${safeInfo2.address},${chain.chainId}:${safeInfo3.address},${chain.chainId}:${safeInfo4.address}`,
        )
        .expect(200)
        .expect(({ body }) => {
          // maxOverviews is 3, so safeInfo4 should be excluded
          const overviews = body as Array<{ address: { value: string } }>;
          expect(overviews.length).toBe(3);
          expect(overviews.map((s) => s.address.value)).toEqual([
            safeInfo1.address,
            safeInfo2.address,
            safeInfo3.address,
          ]);
        });
    });

    it('should degrade a Safe whose portfolio snapshot fails to the balances repository and keep the others', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo1 = safeBuilder().build();
      const safeInfo2 = safeBuilder().build();
      const [polygonValue] = rowValues(1);

      const zerionPositionsResponse = {
        data: [zerionRow('polygon', polygonValue)],
      };

      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();
      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '1000000000000000000')
          .with('token', null)
          .build(),
      ];
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: { usd: 100 },
      };

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo1.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo1), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo2.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo2), status: 200 });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo1.address}/positions/`: {
            // Simulate Zerion API failure for first Safe
            return Promise.reject(new Error('Zerion API error'));
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo1.address}/balances/`: {
            return Promise.resolve({
              data: rawify(transactionApiBalancesResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/price`: {
            return Promise.resolve({
              data: rawify(nativeCoinPriceProviderResponse),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo2.address}/positions/`: {
            return Promise.resolve({
              data: rawify(zerionPositionsResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=USD&safes=${chain.chainId}:${safeInfo1.address},${chain.chainId}:${safeInfo2.address}`,
        )
        .expect(200)
        .expect(({ body }) => {
          // safeInfo1 degrades to the balances fallback, safeInfo2 keeps its Zerion value
          expect(body).toMatchObject([
            { address: { value: safeInfo1.address }, fiatTotal: '100' },
            {
              address: { value: safeInfo2.address },
              fiatTotal: String(polygonValue),
            },
          ]);
        });
    });

    it('should handle invalid Zerion response schema gracefully', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();

      const invalidZerionResponse = {
        data: {
          type: 'invalid',
          // Missing required fields
        },
      };

      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`: {
            // Return invalid response that will fail schema validation
            return Promise.resolve({
              data: rawify(invalidZerionResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=USD&safes=${chain.chainId}:${safeInfo.address}`,
        )
        .expect(200)
        .expect(({ body }) => {
          // Should return empty array since validation failed
          expect(body.length).toBe(0);
        });
    });

    it('should apply trusted filter to Zerion API calls', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();
      const currency = 'USD';

      const zerionPositionsResponse = {
        data: [zerionRow('polygon', faker.number.int({ min: 1 }))],
      };

      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`: {
            return Promise.resolve({
              data: rawify(zerionPositionsResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChainsResponse),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}&trusted=true`,
        )
        .expect(200);

      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${zerionBaseUri}/v1/wallets/${safeInfo.address}/positions/`,
          networkRequest: expect.objectContaining({
            params: expect.objectContaining({
              'filter[trash]': 'only_non_trash',
            }),
          }),
        }),
      );
    });

    it('should fall back to balances repository when Zerion does not list the chain', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();
      const currency = faker.finance.currencyCode();
      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '1000000000000000000')
          .with('token', null)
          .build(),
      ];
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: {
          [currency.toLowerCase()]: 100,
        },
      };
      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`: {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`: {
            return Promise.resolve({ data: rawify(safeInfo), status: 200 });
          }
          case `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`: {
            return Promise.resolve({
              data: rawify(transactionApiBalancesResponse),
              status: 200,
            });
          }
          case `${pricesProviderUrl}/simple/price`: {
            return Promise.resolve({
              data: rawify(nativeCoinPriceProviderResponse),
              status: 200,
            });
          }
          case `${queueBaseUri}/api/v1/multisig-transactions/queue`: {
            return Promise.resolve({
              data: rawify(queuedTransactions),
              status: 200,
            });
          }
          case `${zerionBaseUri}/v1/chains`: {
            return Promise.resolve({
              data: rawify(zerionChains({ ethereum: 1 })),
              status: 200,
            });
          }
          default: {
            return Promise.reject(`No matching rule for url: ${url}`);
          }
        }
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}`,
        )
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              address: { value: safeInfo.address },
              chainId: chain.chainId,
            },
          ]),
        );

      // Verify balances API was called (not Zerion)
      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`,
        }),
      );
      // Verify the Zerion /positions snapshot was NOT fetched
      expect(networkService.get).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('/positions/'),
        }),
      );
    });

    it('should fall back to balances repository when the Zerion chain list request fails', async () => {
      const chain = chainBuilder()
        .with('chainId', zerionChainId)
        .with('isTestnet', false)
        .build();
      const safeInfo = safeBuilder().build();
      const currency = faker.finance.currencyCode();
      const transactionApiBalancesResponse = [
        balanceBuilder()
          .with('tokenAddress', null)
          .with('balance', '1000000000000000000')
          .with('token', null)
          .build(),
      ];
      const nativeCoinPriceProviderResponse = {
        [chain.pricesProvider.nativeCoin as string]: {
          [currency.toLowerCase()]: 100,
        },
      };
      const queuedTransactions = pageBuilder()
        .with('results', [])
        .with('count', 0)
        .build();

      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${zerionBaseUri}/v1/chains`) {
          return Promise.reject(new Error('Zerion unavailable'));
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/safes/${safeInfo.address}/`
        ) {
          return Promise.resolve({ data: rawify(safeInfo), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`
        ) {
          return Promise.resolve({
            data: rawify(transactionApiBalancesResponse),
            status: 200,
          });
        }
        if (url === `${pricesProviderUrl}/simple/price`) {
          return Promise.resolve({
            data: rawify(nativeCoinPriceProviderResponse),
            status: 200,
          });
        }
        if (url === `${queueBaseUri}/api/v1/multisig-transactions/queue`) {
          return Promise.resolve({
            data: rawify(queuedTransactions),
            status: 200,
          });
        }
        return Promise.reject(`No matching rule for url: ${url}`);
      });

      await request(app.getHttpServer())
        .get(
          `/v2/safes?currency=${currency}&safes=${chain.chainId}:${safeInfo.address}`,
        )
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject([
            {
              address: { value: safeInfo.address },
              chainId: chain.chainId,
            },
          ]),
        );

      // Verify balances API was called (fallback due to the failed chain lookup)
      expect(networkService.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${chain.transactionService}/api/v1/safes/${safeInfo.address}/balances/`,
        }),
      );
      // Verify the Zerion /positions snapshot was NOT fetched
      expect(networkService.get).not.toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining('/positions/'),
        }),
      );
    });
  });
});
