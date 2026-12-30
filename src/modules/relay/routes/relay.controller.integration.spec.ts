// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  ExecutionRevertedError,
  encodeFunctionData,
  getAddress,
  type Hex,
  size,
  slice,
  toHex,
} from 'viem';
import type { MockedObject } from 'vitest';
import {
  getDeploymentVersionsByChainIds,
  RELAY_SUPPORTED_CHAIN_IDS,
} from '#/__tests__/deployments.helper';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import safeAbi from '#/abis/safe/v1.4.1/Safe.abi';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import type { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { CacheService } from '#/datasources/cache/cache.service.interface';
import {
  NetworkRequestError,
  NetworkResponseError,
} from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import {
  getMultiSendCallOnlyDeployments,
  getMultiSendDeployments,
  getProxyFactoryDeployments,
  getSafeL2SingletonDeployments,
  getSafeSingletonDeployments,
  getSignerFactoryDeployments,
} from '#/domain/common/utils/deployments';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import { ITransactionApiManager } from '#/domain/interfaces/transaction-api.manager.interface';
import { BalancesService } from '#/modules/balances/routes/balances.service';
import { BlockchainModule } from '#/modules/blockchain/blockchain.module';
import type { FakeBlockchainApiManager } from '#/modules/blockchain/datasources/__tests__/fake.blockchain-api.manager';
import { TestBlockchainApiManagerModule } from '#/modules/blockchain/datasources/__tests__/test.blockchain-api.manager';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { relayerBuilder } from '#/modules/chains/domain/entities/__tests__/relayer.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { Relayer } from '#/modules/chains/domain/entities/relayer.entity';
import {
  multiSendEncoder,
  multiSendTransactionsEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/multi-send-encoder.builder';
import {
  addOwnerWithThresholdEncoder,
  changeThresholdEncoder,
  disableModuleEncoder,
  enableModuleEncoder,
  execTransactionEncoder,
  removeOwnerEncoder,
  setFallbackHandlerEncoder,
  setGuardEncoder,
  setupEncoder,
  swapOwnerEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/safe-encoder.builder';
import {
  execTransactionFromModuleEncoder,
  executeNextTxEncoder,
} from '#/modules/relay/domain/contracts/__tests__/encoders/delay-modifier-encoder.builder';
import {
  erc20ApproveEncoder,
  erc20TransferEncoder,
  erc20TransferFromEncoder,
} from '#/modules/relay/domain/contracts/__tests__/encoders/erc20-encoder.builder';
import { createProxyWithNonceEncoder } from '#/modules/relay/domain/contracts/__tests__/encoders/proxy-factory-encoder.builder';
import { createSignerEncoder } from '#/modules/relay/domain/contracts/__tests__/encoders/signer-factory-encoder.builder';
import { GasPaymentOption } from '#/modules/relay/domain/entities/gas-payment-option.entity';
import type { NoFeeCampaignConfiguration } from '#/modules/relay/domain/entities/relay.configuration';
import { RelayerType } from '#/modules/relay/domain/entities/relayer-type.entity';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { CHAIN_ID_MAXLENGTH } from '#/routes/common/constants';
import { rawify } from '#/validation/entities/raw.entity';

const allSupportedChainIds = RELAY_SUPPORTED_CHAIN_IDS;
const noFeeCampaignChains = Object.keys(
  configuration().relay.noFeeCampaign || {},
);
const nonnoFeeCampaignChainIds = allSupportedChainIds.filter(
  (chainId) => !noFeeCampaignChains.includes(chainId),
);

const dailyLimitChainIds = faker.helpers.arrayElements(
  nonnoFeeCampaignChainIds,
  1,
);

const noFeeCampaignSupportedChainIds = faker.helpers.arrayElements(
  noFeeCampaignChains,
  1,
);

const supportedChainIds = [
  ...dailyLimitChainIds,
  ...noFeeCampaignSupportedChainIds,
];

function relayerTypeForChainId(chainId: string): RelayerType | null {
  if (noFeeCampaignSupportedChainIds.includes(chainId)) {
    return RelayerType.NO_FEE_CAMPAIGN;
  }
  if (dailyLimitChainIds.includes(chainId)) {
    return RelayerType.DAILY_LIMIT;
  }
  return null;
}

// Builds the chain's nested `relayer` object for the given chain: the free
// option matching relayerTypeForChainId, and sponsored Safe creation. Tenderly
// simulation is left disabled since these tests do not exercise the simulation
// gate.
function relayerForChainId(chainId: string): Relayer {
  const type = relayerTypeForChainId(chainId);
  return relayerBuilder()
    .with('type', type)
    .with(
      'gasPaymentOptions',
      type === RelayerType.NO_FEE_CAMPAIGN
        ? [GasPaymentOption.NO_FEE_CAMPAIGN]
        : [GasPaymentOption.FREE_DAILY_LIMIT],
    )
    .with('safeCreationSponsored', true)
    .with('enableTenderlySimulationBeforeRelay', false)
    .build();
}

/** The Transaction Service answers 404 for an address that is not a Safe. */
function rejectAsNotASafe(url: string): Promise<never> {
  return Promise.reject(
    url.includes('/api/v1/safes/')
      ? new NetworkResponseError(new URL(url), { status: 404 } as Response)
      : new Error(`No matching rule for url: ${url}`),
  );
}

const SAFE_VERSIONS = getDeploymentVersionsByChainIds(
  'Safe',
  supportedChainIds,
);
const SAFE_L2_VERSIONS = getDeploymentVersionsByChainIds(
  'SafeL2',
  supportedChainIds,
);
const MULTI_SEND_CALL_ONLY_VERSIONS = getDeploymentVersionsByChainIds(
  'MultiSendCallOnly',
  supportedChainIds,
);
const MULTI_SEND_VERSIONS = getDeploymentVersionsByChainIds(
  'MultiSend',
  supportedChainIds,
);
const PROXY_FACTORY_VERSIONS = getDeploymentVersionsByChainIds(
  'ProxyFactory',
  supportedChainIds,
);

const getScaledBalance = (tokens: bigint | number, decimals = 18): bigint =>
  BigInt(tokens) * BigInt(10) ** BigInt(decimals);

const nonceCall = encodeFunctionData({ abi: safeAbi, functionName: 'nonce' });

describe('Relay controller', () => {
  let app: INestApplication<Server>;
  let configurationService: MockedObject<IConfigurationService>;
  let networkService: MockedObject<INetworkService>;
  let balancesService: MockedObject<BalancesService>;
  let getTokenBalance: MockedObject<BalancesService>['getTokenBalance'];
  let cacheService: FakeCacheService;
  let transactionApiManager: ITransactionApiManager;
  let blockchainApiManager: FakeBlockchainApiManager;
  // The on-chain check a free relay of a call on an existing Safe must pass.
  const ethCall = vi.fn();
  // The gas a no-fee campaign relay is estimated to need.
  const estimateGas = vi.fn();
  let safeConfigUrl: string;
  let relayUrl: string;
  let relayLimit: number;

  beforeAll(async () => {
    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      relay: {
        ...defaultConfiguration.relay,
        limit: 5,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      modules: [
        {
          originalModule: BlockchainModule,
          testModule: TestBlockchainApiManagerModule,
        },
      ],
    });

    blockchainApiManager = moduleFixture.get(IBlockchainApiManager);
    configurationService = moduleFixture.get(IConfigurationService);
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    relayUrl = configurationService.getOrThrow('relay.baseUri');
    relayLimit = configurationService.getOrThrow('relay.limit');
    networkService = moduleFixture.get(NetworkService);
    balancesService = moduleFixture.get(BalancesService);
    getTokenBalance = balancesService.getTokenBalance;
    cacheService = moduleFixture.get(CacheService);
    transactionApiManager = moduleFixture.get(ITransactionApiManager);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    networkService.get.mockReset();
    networkService.post.mockReset();
    networkService.patch.mockReset();
    networkService.postForm.mockReset();
    networkService.delete.mockReset();
    balancesService.getTokenBalance = getTokenBalance;
    cacheService.clear();
    // Answers a new nonce each time, so that no relay is still in progress.
    let nonce = faker.number.int({ max: 1_000_000 });
    ethCall.mockReset().mockImplementation(({ data }) =>
      Promise.resolve({
        data: toHex(data === nonceCall ? nonce++ : 1, { size: 32 }),
      }),
    );
    estimateGas.mockReset().mockResolvedValue(1n);
    blockchainApiManager.getUncachedApi.mockResolvedValue({
      call: ethCall,
      request: async () => toHex(await estimateGas()),
    });
    for (const chainId of allSupportedChainIds) {
      transactionApiManager.destroyApi(chainId);
    }
  });

  afterAll(async () => {
    await app?.close();
  });

  // Regular relay tests for chains without no-fee campaign configuration
  describe.each(supportedChainIds)('Common Tests: Chain %s', (chainId) => {
    beforeEach(() => {
      if (noFeeCampaignSupportedChainIds.includes(chainId)) {
        const noFeeConfig = configurationService.get(
          'relay.noFeeCampaign',
        ) as NoFeeCampaignConfiguration;

        const tokenBalance = {
          tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
            ?.safeTokenAddress as string,
          balance: (BigInt(100) * BigInt(10 ** 18)).toString(),
          fiatBalance: '1000',
          fiatConversion: '1',
          tokenInfo: {
            decimals: 18, // Required for token balance calculation
            symbol: 'SAFE',
            name: 'Safe Token',
          },
        };
        balancesService.getTokenBalance = vi
          .fn()
          .mockResolvedValue(tokenBalance);
      }
    });

    describe('POST /v1/chains/:chainId/relay', () => {
      describe('Relayer', () => {
        describe('Recovery', () => {
          describe.each([
            [
              'execTransactionFromModule (Proposals)',
              execTransactionFromModuleEncoder,
            ],
            ['executeNextTx (Execution)', executeNextTxEncoder],
          ])('%s', (_, encoder) => {
            it('should return 201 when executing a singular transaction', async () => {
              const chain = chainBuilder()
                .with('chainId', chainId)
                .with('relayer', relayerForChainId(chainId))
                .build();
              const safes = faker.helpers.multiple(
                () => getAddress(faker.finance.ethereumAddress()),
                { count: { min: 1, max: 4 } },
              );
              const version = faker.system.semver();
              const safeAddress = faker.helpers.arrayElement(safes);
              const data = encoder()
                .with('to', safeAddress)
                .with(
                  'data',
                  execTransactionEncoder()
                    .with('data', addOwnerWithThresholdEncoder().encode())
                    .encode(),
                )
                .encode();
              const moduleAddress = getAddress(faker.finance.ethereumAddress());
              const taskId = faker.string.uuid();
              networkService.get.mockImplementation(({ url }) => {
                switch (url) {
                  case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                    return Promise.resolve({
                      data: rawify(chain),
                      status: 200,
                    });
                  case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                    return Promise.resolve({
                      data: rawify({ safes }),
                      status: 200,
                    });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });
              networkService.post.mockImplementation(({ url }) => {
                switch (url) {
                  case `${relayUrl}/safe-transactions`:
                    return Promise.resolve({
                      data: rawify({ taskId }),
                      status: 201,
                    });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });

              await request(app.getHttpServer())
                .post(`/v1/chains/${chain.chainId}/relay`)
                .send({
                  version,
                  to: moduleAddress,
                  data,
                })
                .expect(201)
                .expect({
                  taskId,
                });
            });

            it('should return 201 when executing a batch of transactions', async () => {
              const chain = chainBuilder()
                .with('chainId', chainId)
                .with('relayer', relayerForChainId(chainId))
                .build();
              const safes = faker.helpers.multiple(
                () => getAddress(faker.finance.ethereumAddress()),
                { count: { min: 2, max: 4 } },
              );
              // We don't need to test all possible combinations as we only use the address
              // to check the officiality of the MultiSend. The rest is universal for all.
              const multiSendVersion = faker.helpers.arrayElement(
                MULTI_SEND_VERSIONS[chain.chainId],
              );
              const [multiSendAddress] = getMultiSendDeployments({
                chainId: chain.chainId,
                version: multiSendVersion,
              });
              const safeAddress = faker.helpers.arrayElement(safes);
              const data = encoder()
                .with('to', multiSendAddress)
                .with(
                  'data',
                  multiSendEncoder()
                    .with(
                      'transactions',
                      multiSendTransactionsEncoder(
                        [
                          execTransactionEncoder()
                            .with(
                              'data',
                              addOwnerWithThresholdEncoder().encode(),
                            )
                            .encode(),
                          execTransactionEncoder()
                            .with('data', changeThresholdEncoder().encode())
                            .encode(),
                        ].map((data) => ({
                          operation: faker.number.int({ min: 0, max: 1 }),
                          data,
                          to: safeAddress,
                          value: faker.number.bigInt(),
                        })),
                      ),
                    )
                    .encode(),
                )
                .encode();
              const moduleAddress = getAddress(faker.finance.ethereumAddress());
              const taskId = faker.string.uuid();
              networkService.get.mockImplementation(({ url }) => {
                switch (url) {
                  case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                    return Promise.resolve({
                      data: rawify(chain),
                      status: 200,
                    });
                  case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                    return Promise.resolve({
                      data: rawify({ safes }),
                      status: 200,
                    });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });
              networkService.post.mockImplementation(({ url }) => {
                switch (url) {
                  case `${relayUrl}/safe-transactions`:
                    return Promise.resolve({
                      data: rawify({ taskId }),
                      status: 201,
                    });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });

              await request(app.getHttpServer())
                .post(`/v1/chains/${chain.chainId}/relay`)
                .send({
                  version: multiSendVersion,
                  to: moduleAddress,
                  data,
                })
                .expect(201)
                .expect({
                  taskId,
                });
            });
          });
        });

        describe('Safe', () => {
          describe.each(SAFE_VERSIONS[chainId])(
            'v%s execTransaction',
            (version) => {
              it('should return 201 when sending native currency to another party', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with('value', faker.number.bigInt())
                  .encode();
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(201)
                  .expect({
                    taskId,
                  });
              });

              it('should return 201 with gasLimit provided but not forwarded to the relay provider', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const gasLimit = faker.string.numeric({ exclude: '0' });
                const data = execTransactionEncoder().encode();
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                    gasLimit,
                  })
                  .expect(201)
                  .expect({
                    taskId,
                  });

                // gasLimit should not be forwarded to the relay provider
                expect(networkService.post).toHaveBeenCalledWith({
                  url: `${relayUrl}/safe-transactions`,
                  data: expect.not.objectContaining({
                    gasLimit: expect.anything(),
                  }),
                  networkRequest: expect.any(Object),
                });
              });

              it.each([
                [
                  '`transfer`ing ERC-20 tokens to another party',
                  erc20TransferEncoder().encode(),
                ],
                [
                  '`transferFrom`ing ERC-20 tokens to another party',
                  erc20TransferFromEncoder().encode(),
                ],
                ['`approve`ing ERC-20 tokens', erc20ApproveEncoder().encode()],
                ['cancelling a transaction', '0x' as const],
                [
                  'making an addOwnerWithThreshold call',
                  addOwnerWithThresholdEncoder().encode(),
                ],
                [
                  'making a changeThreshold call',
                  changeThresholdEncoder().encode(),
                ],
                ['making an enableModule call', enableModuleEncoder().encode()],
                [
                  'making a disableModule call',
                  disableModuleEncoder().encode(),
                ],
                ['making a removeOwner call', removeOwnerEncoder().encode()],
                [
                  'making a setFallbackHandler call',
                  setFallbackHandlerEncoder().encode(),
                ],
                ['making a setGuard call', setGuardEncoder().encode()],
                ['making a swapOwner call', swapOwnerEncoder().encode()],
              ])(
                `should return 201 when %s`,
                async (_, execTransactionData) => {
                  const chain = chainBuilder()
                    .with('chainId', chainId)
                    .with('relayer', relayerForChainId(chainId))
                    .build();
                  const safe = safeBuilder().build();
                  const data = execTransactionEncoder()
                    .with('data', execTransactionData)
                    .encode();
                  const taskId = faker.string.uuid();
                  networkService.get.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                        return Promise.resolve({
                          data: rawify(chain),
                          status: 200,
                        });
                      case `${chain.transactionService}/api/v1/safes/${safe.address}/`:
                        // Official mastercopy
                        return Promise.resolve({
                          data: rawify(safe),
                          status: 200,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });
                  networkService.post.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${relayUrl}/safe-transactions`:
                        return Promise.resolve({
                          data: rawify({ taskId }),
                          status: 201,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });

                  await request(app.getHttpServer())
                    .post(`/v1/chains/${chain.chainId}/relay`)
                    .send({
                      version,
                      to: safe.address,
                      data,
                    })
                    .expect(201)
                    .expect({
                      taskId,
                    });
                },
              );

              it('should return 201 calling execTransaction on a nested Safe', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with('to', safeAddress)
                  .with('data', execTransactionEncoder().encode())
                  .encode();
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(201)
                  .expect({
                    taskId,
                  });
              });
            },
          );
        });

        describe('MultiSendCallOnly', () => {
          describe.each(MULTI_SEND_CALL_ONLY_VERSIONS[chainId])(
            'v%s multiSend',
            (version) => {
              it('should return 201 when entire batch is valid', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const transactions = [
                  execTransactionEncoder()
                    .with('data', addOwnerWithThresholdEncoder().encode())
                    .encode(),
                  execTransactionEncoder()
                    .with('data', changeThresholdEncoder().encode())
                    .encode(),
                ].map((data) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  to: safeAddress,
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                const to = faker.helpers.arrayElement(
                  getMultiSendCallOnlyDeployments({
                    version,
                    chainId,
                  }),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(201)
                  .expect({
                    taskId,
                  });
              });
            },
          );
        });

        describe('MultiSend', () => {
          describe.each(MULTI_SEND_VERSIONS[chainId])(
            'v%s multiSend',
            (version) => {
              it('should return 201 when entire batch is valid', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const transactions = [
                  execTransactionEncoder()
                    .with('data', addOwnerWithThresholdEncoder().encode())
                    .encode(),
                  execTransactionEncoder()
                    .with('data', changeThresholdEncoder().encode())
                    .encode(),
                ].map((data) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  to: safeAddress,
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                const to = faker.helpers.arrayElement(
                  getMultiSendDeployments({
                    version,
                    chainId,
                  }),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(201)
                  .expect({
                    taskId,
                  });
              });
            },
          );
        });

        describe('ProxyFactory', () => {
          describe.each(PROXY_FACTORY_VERSIONS[chainId])(
            'v%s createProxyWithNonce',
            (version) => {
              if (SAFE_VERSIONS[chainId].includes(version)) {
                it('should return the limit addresses when creating an official Safe', async () => {
                  const chain = chainBuilder()
                    .with('chainId', chainId)
                    .with('relayer', relayerForChainId(chainId))
                    .build();
                  const owners = [
                    getAddress(faker.finance.ethereumAddress()),
                    getAddress(faker.finance.ethereumAddress()),
                  ];
                  const singleton = faker.helpers.arrayElement(
                    getSafeSingletonDeployments({
                      version,
                      chainId,
                    }),
                  );
                  const to = faker.helpers.arrayElement(
                    getProxyFactoryDeployments({
                      version,
                      chainId,
                    }),
                  );
                  const data = createProxyWithNonceEncoder()
                    .with('singleton', singleton)
                    .with(
                      'initializer',
                      setupEncoder().with('owners', owners).encode(),
                    )
                    .encode();
                  const taskId = faker.string.uuid();
                  networkService.get.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                        return Promise.resolve({
                          data: rawify(chain),
                          status: 200,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });
                  networkService.post.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${relayUrl}/safe-transactions`:
                        return Promise.resolve({
                          data: rawify({ taskId }),
                          status: 201,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });

                  await request(app.getHttpServer())
                    .post(`/v1/chains/${chain.chainId}/relay`)
                    .send({
                      version,
                      to,
                      data,
                    })
                    .expect(201)
                    .expect({
                      taskId,
                    });
                });

                it('should throw when using an unofficial ProxyFactory to create an official Safe', async () => {
                  const chain = chainBuilder()
                    .with('chainId', chainId)
                    .with('relayer', relayerForChainId(chainId))
                    .build();
                  const owners = [
                    getAddress(faker.finance.ethereumAddress()),
                    getAddress(faker.finance.ethereumAddress()),
                  ];
                  const singleton = faker.helpers.arrayElement(
                    getSafeSingletonDeployments({
                      version,
                      chainId,
                    }),
                  );
                  // Unofficial ProxyFactory
                  const to = getAddress(faker.finance.ethereumAddress());
                  const data = createProxyWithNonceEncoder()
                    .with('singleton', singleton)
                    .with(
                      'initializer',
                      setupEncoder().with('owners', owners).encode(),
                    )
                    .encode();
                  const taskId = faker.string.uuid();
                  networkService.get.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                        return Promise.resolve({
                          data: rawify(chain),
                          status: 200,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });
                  networkService.post.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${relayUrl}/safe-transactions`:
                        return Promise.resolve({
                          data: rawify({ taskId }),
                          status: 201,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });

                  await request(app.getHttpServer())
                    .post(`/v1/chains/${chain.chainId}/relay`)
                    .send({
                      version,
                      to,
                      data,
                    })
                    .expect(422)
                    .expect({
                      message: 'Unofficial ProxyFactory contract.',
                      statusCode: 422,
                    });
                });
              }

              if (SAFE_L2_VERSIONS[chainId].includes(version)) {
                it('should return the limit addresses when creating an official L2 Safe', async () => {
                  const chain = chainBuilder()
                    .with('chainId', chainId)
                    .with('relayer', relayerForChainId(chainId))
                    .build();
                  const owners = [
                    getAddress(faker.finance.ethereumAddress()),
                    getAddress(faker.finance.ethereumAddress()),
                  ];
                  const singleton = faker.helpers.arrayElement(
                    getSafeL2SingletonDeployments({
                      version,
                      chainId,
                    }),
                  );
                  const to = faker.helpers.arrayElement(
                    getProxyFactoryDeployments({
                      version,
                      chainId,
                    }),
                  );
                  const data = createProxyWithNonceEncoder()
                    .with('singleton', singleton)
                    .with(
                      'initializer',
                      setupEncoder().with('owners', owners).encode(),
                    )
                    .encode();
                  const taskId = faker.string.uuid();
                  networkService.get.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                        return Promise.resolve({
                          data: rawify(chain),
                          status: 200,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });
                  networkService.post.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${relayUrl}/safe-transactions`:
                        return Promise.resolve({
                          data: rawify({ taskId }),
                          status: 201,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });

                  await request(app.getHttpServer())
                    .post(`/v1/chains/${chain.chainId}/relay`)
                    .send({
                      version,
                      to,
                      data,
                    })
                    .expect(201)
                    .expect({
                      taskId,
                    });
                });

                it('should throw when using an unofficial ProxyFactory to create an official L2 Safe', async () => {
                  const chain = chainBuilder()
                    .with('chainId', chainId)
                    .with('relayer', relayerForChainId(chainId))
                    .build();
                  const owners = [
                    getAddress(faker.finance.ethereumAddress()),
                    getAddress(faker.finance.ethereumAddress()),
                  ];
                  const singleton = faker.helpers.arrayElement(
                    getSafeL2SingletonDeployments({
                      version,
                      chainId,
                    }),
                  );
                  // Unofficial ProxyFactory
                  const to = getAddress(faker.finance.ethereumAddress());
                  const data = createProxyWithNonceEncoder()
                    .with('singleton', singleton)
                    .with(
                      'initializer',
                      setupEncoder().with('owners', owners).encode(),
                    )
                    .encode();
                  const taskId = faker.string.uuid();
                  networkService.get.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                        return Promise.resolve({
                          data: rawify(chain),
                          status: 200,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });
                  networkService.post.mockImplementation(({ url }) => {
                    switch (url) {
                      case `${relayUrl}/safe-transactions`:
                        return Promise.resolve({
                          data: rawify({ taskId }),
                          status: 201,
                        });
                      default:
                        return Promise.reject(
                          `No matching rule for url: ${url}`,
                        );
                    }
                  });

                  await request(app.getHttpServer())
                    .post(`/v1/chains/${chain.chainId}/relay`)
                    .send({
                      version,
                      to,
                      data,
                    })
                    .expect(422)
                    .expect({
                      message: 'Unofficial ProxyFactory contract.',
                      statusCode: 422,
                    });
                });
              }
            },
          );
        });
      });

      describe('Transaction validation', () => {
        describe('Recovery', () => {
          describe.each([
            [
              'execTransactionFromModule (Proposals)',
              execTransactionFromModuleEncoder,
            ],
            ['executeNextTx (Execution)', executeNextTxEncoder],
          ])('%s', (_, encoder) => {
            describe('Singular', () => {
              it('should return 422 when executing a non-owner management transaction', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: { min: 1, max: 4 } },
                );
                const version = faker.system.semver();
                const safeAddress = faker.helpers.arrayElement(safes);
                const data = encoder()
                  .with('to', safeAddress)
                  .with(
                    'data',
                    execTransactionEncoder()
                      .with('data', execTransactionEncoder().encode())
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when the module is not enabled on the Safe', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: { min: 1, max: 4 } },
                );
                const version = faker.system.semver();
                const safeAddress = getAddress(faker.finance.ethereumAddress()); // Not in safes
                const data = encoder()
                  .with('to', safeAddress)
                  .with(
                    'data',
                    execTransactionEncoder()
                      .with('data', addOwnerWithThresholdEncoder().encode())
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });
            });

            describe('Batch', () => {
              it('should return 422 when a non-owner management transaction is in a batch', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: { min: 2, max: 4 } },
                );
                // We don't need to test all possible combinations as we only use the address
                // to check the officiality of the MultiSend. The rest is universal for all.
                const multiSendVersion = faker.helpers.arrayElement(
                  MULTI_SEND_VERSIONS[chain.chainId],
                );
                const [multiSendAddress] = getMultiSendDeployments({
                  chainId: chain.chainId,
                  version: multiSendVersion,
                });
                const safeAddress = faker.helpers.arrayElement(safes);
                const data = encoder()
                  .with('to', multiSendAddress)
                  .with(
                    'data',
                    multiSendEncoder()
                      .with(
                        'transactions',
                        multiSendTransactionsEncoder(
                          [
                            execTransactionEncoder()
                              .with(
                                'data',
                                addOwnerWithThresholdEncoder().encode(),
                              )
                              .encode(),
                            execTransactionEncoder()
                              // Not an owner management transaction
                              .with('data', execTransactionEncoder().encode())
                              .encode(),
                          ].map((data) => ({
                            operation: faker.number.int({ min: 0, max: 1 }),
                            data,
                            to: safeAddress,
                            value: faker.number.bigInt(),
                          })),
                        ),
                      )
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version: multiSendVersion,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when the module is not enabled on a Safe in a batch', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: 2 },
                );
                // We don't need to test all possible combinations as we only use the address
                // to check the officiality of the MultiSend. The rest is universal for all.
                const multiSendVersion = faker.helpers.arrayElement(
                  MULTI_SEND_VERSIONS[chain.chainId],
                );
                const [multiSendAddress] = getMultiSendDeployments({
                  chainId: chain.chainId,
                  version: multiSendVersion,
                });
                const data = encoder()
                  .with('to', multiSendAddress)
                  .with(
                    'data',
                    multiSendEncoder()
                      .with(
                        'transactions',
                        multiSendTransactionsEncoder(
                          [
                            execTransactionEncoder()
                              .with(
                                'data',
                                addOwnerWithThresholdEncoder().encode(),
                              )
                              .encode(),
                            execTransactionEncoder()
                              .with('data', changeThresholdEncoder().encode())
                              .encode(),
                          ].map((data) => ({
                            operation: faker.number.int({ min: 0, max: 1 }),
                            data,
                            // Not in safes
                            to: getAddress(faker.finance.ethereumAddress()),
                            value: faker.number.bigInt(),
                          })),
                        ),
                      )
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version: multiSendVersion,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when the module is recovering more than one Safe in a batch', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: { min: 2, max: 4 } },
                );
                // We don't need to test all possible combinations as we only use the address
                // to check the officiality of the MultiSend. The rest is universal for all.
                const multiSendVersion = faker.helpers.arrayElement(
                  MULTI_SEND_VERSIONS[chain.chainId],
                );
                const [multiSendAddress] = getMultiSendDeployments({
                  chainId: chain.chainId,
                  version: multiSendVersion,
                });
                const data = encoder()
                  .with('to', multiSendAddress)
                  .with(
                    'data',
                    multiSendEncoder()
                      .with(
                        'transactions',
                        multiSendTransactionsEncoder(
                          [
                            execTransactionEncoder()
                              .with(
                                'data',
                                addOwnerWithThresholdEncoder().encode(),
                              )
                              .encode(),
                            execTransactionEncoder()
                              .with('data', changeThresholdEncoder().encode())
                              .encode(),
                          ].map((data, i) => ({
                            operation: faker.number.int({ min: 0, max: 1 }),
                            data,
                            // More than one Safe
                            to: safes[i],
                            value: faker.number.bigInt(),
                          })),
                        ),
                      )
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version: multiSendVersion,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when not an official MultiSend', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const version = faker.system.semver();
                const safes = faker.helpers.multiple(
                  () => getAddress(faker.finance.ethereumAddress()),
                  { count: { min: 1, max: 4 } },
                );
                const safeAddress = faker.helpers.arrayElement(safes);
                const data = encoder()
                  // to is not a MultiSend
                  .with(
                    'data',
                    multiSendEncoder()
                      .with(
                        'transactions',
                        multiSendTransactionsEncoder(
                          [
                            execTransactionEncoder()
                              .with(
                                'data',
                                addOwnerWithThresholdEncoder().encode(),
                              )
                              .encode(),
                            execTransactionEncoder()
                              .with('data', changeThresholdEncoder().encode())
                              .encode(),
                          ].map((data) => ({
                            operation: faker.number.int({ min: 0, max: 1 }),
                            data,
                            to: safeAddress,
                            value: faker.number.bigInt(),
                          })),
                        ),
                      )
                      .encode(),
                  )
                  .encode();
                const moduleAddress = getAddress(
                  faker.finance.ethereumAddress(),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                      return Promise.resolve({
                        data: rawify({ safes }),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: moduleAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });
            });
          });
        });

        describe('Safe', () => {
          describe.each(SAFE_VERSIONS[chainId])(
            'v%s execTransaction',
            (version) => {
              // execTransaction
              it('should return 422 when sending native currency to self', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with('to', safeAddress)
                  .with('value', faker.number.bigInt())
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              // transfer (execTransaction)
              it('should return 422 `transfer`ing ERC-20 tokens to self', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with(
                    'data',
                    erc20TransferEncoder().with('to', safeAddress).encode(),
                  )
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              // transferFrom (execTransaction)
              it('should return 422 `transferFrom`ing ERC-20 tokens to self', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with(
                    'data',
                    erc20TransferFromEncoder()
                      .with('recipient', safeAddress)
                      .encode(),
                  )
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              it('should return 422 `transferFrom`ing ERC-20 tokens from sender to sender as recipient', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const recipient = getAddress(faker.finance.ethereumAddress());
                const data = execTransactionEncoder()
                  .with(
                    'data',
                    erc20TransferFromEncoder()
                      .with('sender', recipient)
                      .with('recipient', recipient)
                      .encode(),
                  )
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              // approve (execTransaction)
              it('should return 422 when trying to call an ERC-20 method on the Safe', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with('to', safeAddress)
                  .with('data', erc20ApproveEncoder().encode())
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });

              // Unofficial mastercopy
              it('should return 422 when the mastercopy is not official', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safeAddress = faker.finance.ethereumAddress();
                const data = execTransactionEncoder()
                  .with('value', faker.number.bigInt())
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Unofficial mastercopy
                      return Promise.reject(new Error('Not found'));
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to: safeAddress,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message: 'Unsupported base contract.',
                    statusCode: 422,
                  });
              });
            },
          );
        });

        describe('MultiSendCallOnly', () => {
          describe.each(MULTI_SEND_CALL_ONLY_VERSIONS[chainId])(
            'v%s multiSend',
            (version) => {
              it('should return 422 when the batch has an invalid transaction', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const transactions = [
                  execTransactionEncoder().encode(),
                  // Native ERC-20 transfer
                  erc20TransferEncoder().encode(),
                ].map((data) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  to: getAddress(safe.address),
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                const to = faker.helpers.arrayElement(
                  getMultiSendCallOnlyDeployments({
                    version,
                    chainId,
                  }),
                );
                const taskId = faker.string.uuid();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safe.address}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid multiSend call. The batch is not all execTransaction calls to same address.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when the mastercopy is not official', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const transactions = [
                  execTransactionEncoder()
                    .with('data', addOwnerWithThresholdEncoder().encode())
                    .encode(),
                  execTransactionEncoder()
                    .with('data', changeThresholdEncoder().encode())
                    .encode(),
                ].map((data) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  to: safeAddress,
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                const to = faker.helpers.arrayElement(
                  getMultiSendCallOnlyDeployments({
                    version,
                    chainId,
                  }),
                );
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Unofficial mastercopy
                      return Promise.reject(new Error('Not found'));
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message: 'Unsupported base contract.',
                    statusCode: 422,
                  });
              });

              it('should return 422 when the batch is to varying parties', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const otherParty = getAddress(faker.finance.ethereumAddress());
                const transactions = [
                  execTransactionEncoder().with('to', safeAddress).encode(),
                  execTransactionEncoder().with('to', otherParty).encode(),
                ].map((data, i) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  // Varying parties
                  to: i === 0 ? safeAddress : otherParty,
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                const to = faker.helpers.arrayElement(
                  getMultiSendCallOnlyDeployments({
                    version,
                    chainId,
                  }),
                );
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Unofficial mastercopy
                      return Promise.reject(new Error('Not found'));
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid multiSend call. The batch is not all execTransaction calls to same address.',
                    statusCode: 422,
                  });
              });

              it('should return 422 for unofficial MultiSend deployments', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const transactions = [
                  execTransactionEncoder()
                    .with('data', addOwnerWithThresholdEncoder().encode())
                    .encode(),
                  execTransactionEncoder()
                    .with('data', changeThresholdEncoder().encode())
                    .encode(),
                ].map((data) => ({
                  operation: faker.number.int({ min: 0, max: 1 }),
                  data,
                  to: safeAddress,
                  value: faker.number.bigInt(),
                }));
                const data = multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(transactions),
                  )
                  .encode();
                // Unofficial MultiSend deployment
                const to = faker.finance.ethereumAddress();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      // Official mastercopy
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message: 'Unofficial MultiSend contract.',
                    statusCode: 422,
                  });
              });
            },
          );
        });

        describe('ProxyFactory', () => {
          describe.each(PROXY_FACTORY_VERSIONS[chainId])(
            'v%s createProxyWithNonce',
            (version) => {
              it('should return 422 creating an unofficial Safe', async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const owners = [
                  getAddress(faker.finance.ethereumAddress()),
                  getAddress(faker.finance.ethereumAddress()),
                ];
                const singleton = faker.finance.ethereumAddress();
                const to = faker.finance.ethereumAddress();
                const data = createProxyWithNonceEncoder()
                  .with('singleton', getAddress(singleton))
                  .with(
                    'initializer',
                    setupEncoder().with('owners', owners).encode(),
                  )
                  .encode();
                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chain.chainId}/relay`)
                  .send({
                    version,
                    to,
                    data,
                  })
                  .expect(422)
                  .expect({
                    message:
                      'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
                    statusCode: 422,
                  });
              });
            },
          );
        });

        it('should return 422 if the gasLimit is invalid', async () => {
          // Version supported by all contracts
          const version = '1.3.0';
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          const data = execTransactionEncoder()
            .with('value', faker.number.bigInt())
            .encode();
          const gasLimit = 'invalid';

          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              version,
              to: safeAddress,
              data,
              gasLimit,
            })
            .expect(422)
            .expect({
              statusCode: 422,
              code: 'custom',
              path: ['gasLimit'],
              message: 'Unable to parse value',
            });
        });

        it('should otherwise return 422', async () => {
          // Version supported by all contracts
          const version = '1.3.0';
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          const data = erc20TransferEncoder().encode();
          networkService.get.mockImplementation(({ url }) => {
            switch (url) {
              case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                return Promise.resolve({ data: rawify(chain), status: 200 });
              case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                // Official mastercopy
                return Promise.resolve({ data: rawify(safe), status: 200 });
              default:
                return Promise.reject(`No matching rule for url: ${url}`);
            }
          });

          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              version,
              to: safeAddress,
              data,
            })
            .expect(422)
            .expect({
              message:
                'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
              statusCode: 422,
            });
        });
      });

      it('should return 503 if the relayer throws', async () => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const data = execTransactionEncoder().encode();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safe.address}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.reject(new Error('Relayer error'));
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chain.chainId}/relay`)
          .send({
            to: safe.address,
            data,
            version,
          })
          .expect(503);
      });
    });
  });

  describe.each(dailyLimitChainIds)('Daily limit tests %s', (chainId) => {
    describe('Rate limiting', () => {
      describe('Recovery', () => {
        describe.each([
          [
            'execTransactionFromModule (Proposals)',
            execTransactionFromModuleEncoder,
          ],
        ])('%s', (_, encoder) => {
          it('should increment the rate limit counter with singular recovery calls', async () => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();
            const safes = faker.helpers.multiple(
              () => getAddress(faker.finance.ethereumAddress()),
              { count: { min: 1, max: 4 } },
            );
            const version = faker.system.semver();
            const safeAddress = faker.helpers.arrayElement(safes);
            const data = encoder()
              .with('to', safeAddress)
              .with(
                'data',
                execTransactionEncoder()
                  .with('data', addOwnerWithThresholdEncoder().encode())
                  .encode(),
              )
              .encode();
            const moduleAddress = getAddress(faker.finance.ethereumAddress());
            const taskId = faker.string.uuid();
            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                  return Promise.resolve({
                    data: rawify(
                      safeBuilder().with('address', safeAddress).build(),
                    ),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                  return Promise.resolve({
                    data: rawify({ safes }),
                    status: 200,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });
            networkService.post.mockImplementation(({ url }) => {
              switch (url) {
                case `${relayUrl}/safe-transactions`:
                  return Promise.resolve({
                    data: rawify({ taskId }),
                    status: 201,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            await request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({
                version,
                to: moduleAddress,
                data,
              })
              .expect(201)
              .expect({
                taskId,
              });

            await request(app.getHttpServer())
              .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
              .expect(({ body }) => {
                expect(body).toMatchObject({
                  remaining: 4,
                });
              });
          });

          it('should increment the rate limit counter with batch recovery calls', async () => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();
            const safes = faker.helpers.multiple(
              () => getAddress(faker.finance.ethereumAddress()),
              { count: { min: 2, max: 4 } },
            );
            // We don't need to test all possible combinations as we only use the address
            // to check the officiality of the MultiSend. The rest is universal for all.
            const multiSendVersion = faker.helpers.arrayElement(
              MULTI_SEND_VERSIONS[chain.chainId],
            );
            const [multiSendAddress] = getMultiSendDeployments({
              chainId: chain.chainId,
              version: multiSendVersion,
            });
            const safeAddress = faker.helpers.arrayElement(safes);
            const data = encoder()
              .with('to', multiSendAddress)
              .with(
                'data',
                multiSendEncoder()
                  .with(
                    'transactions',
                    multiSendTransactionsEncoder(
                      [
                        execTransactionEncoder()
                          .with('data', addOwnerWithThresholdEncoder().encode())
                          .encode(),
                        execTransactionEncoder()
                          .with('data', changeThresholdEncoder().encode())
                          .encode(),
                      ].map((data) => ({
                        operation: faker.number.int({ min: 0, max: 1 }),
                        data,
                        to: safeAddress,
                        value: faker.number.bigInt(),
                      })),
                    ),
                  )
                  .encode(),
              )
              .encode();
            const moduleAddress = getAddress(faker.finance.ethereumAddress());
            const taskId = faker.string.uuid();
            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chain.chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                  return Promise.resolve({
                    data: rawify(
                      safeBuilder().with('address', safeAddress).build(),
                    ),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/modules/${moduleAddress}/safes/`:
                  return Promise.resolve({
                    data: rawify({ safes }),
                    status: 200,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });
            networkService.post.mockImplementation(({ url }) => {
              switch (url) {
                case `${relayUrl}/safe-transactions`:
                  return Promise.resolve({
                    data: rawify({ taskId }),
                    status: 201,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            await request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({
                version: multiSendVersion,
                to: moduleAddress,
                data,
              })
              .expect(201)
              .expect({
                taskId,
              });

            await request(app.getHttpServer())
              .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
              .expect(({ body }) => {
                expect(body).toMatchObject({
                  remaining: 4,
                });
              });
          });
        });
      });

      describe('Safe', () => {
        it.each(SAFE_VERSIONS[chainId])(
          'should increment the rate limit counter of v%s execTransaction calls',
          async (version) => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();
            const safe = safeBuilder().build();
            const safeAddress = getAddress(safe.address);
            const data = execTransactionEncoder()
              .with('value', faker.number.bigInt())
              .encode();
            const taskId = faker.string.uuid();
            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                  // Official mastercopy
                  return Promise.resolve({
                    data: rawify(safe),
                    status: 200,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });
            networkService.post.mockImplementation(({ url }) => {
              switch (url) {
                case `${relayUrl}/safe-transactions`:
                  return Promise.resolve({
                    data: rawify({ taskId }),
                    status: 201,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            await request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({
                version,
                to: safeAddress,
                data,
              });

            await request(app.getHttpServer())
              .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
              .expect(({ body }) => {
                expect(body).toMatchObject({
                  remaining: 4,
                });
              });
          },
        );
      });

      describe('MultiSendCallOnly', () => {
        it.each(MULTI_SEND_CALL_ONLY_VERSIONS[chainId])(
          'should increment the rate limit counter of v%s multiSend calls',
          async (version) => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();
            const safe = safeBuilder().build();
            const safeAddress = getAddress(safe.address);
            const transactions = [
              execTransactionEncoder()
                .with('data', addOwnerWithThresholdEncoder().encode())
                .encode(),
              execTransactionEncoder()
                .with('data', changeThresholdEncoder().encode())
                .encode(),
            ].map((data) => ({
              operation: faker.number.int({ min: 0, max: 1 }),
              data,
              to: safeAddress,
              value: faker.number.bigInt(),
            }));
            const data = multiSendEncoder()
              .with('transactions', multiSendTransactionsEncoder(transactions))
              .encode();
            const to = faker.helpers.arrayElement(
              getMultiSendCallOnlyDeployments({
                version,
                chainId,
              }),
            );
            const taskId = faker.string.uuid();
            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                  // Official mastercopy
                  return Promise.resolve({
                    data: rawify(safe),
                    status: 200,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });
            networkService.post.mockImplementation(({ url }) => {
              switch (url) {
                case `${relayUrl}/safe-transactions`:
                  return Promise.resolve({
                    data: rawify({ taskId }),
                    status: 201,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            await request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({
                version,
                to,
                data,
              });

            await request(app.getHttpServer())
              .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
              .expect(({ body }) => {
                expect(body).toMatchObject({
                  remaining: 4,
                });
              });
          },
        );
      });

      describe('ProxyFactory', () => {
        it.each(PROXY_FACTORY_VERSIONS[chainId])(
          'should increment the rate limit counter of the owners of a v%s createProxyWithNonce call',
          async (version) => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();

            const owners = [
              getAddress(faker.finance.ethereumAddress()),
              getAddress(faker.finance.ethereumAddress()),
            ];
            const singleton = faker.helpers.arrayElement(
              getSafeSingletonDeployments({
                version,
                chainId,
              }),
            );
            const to = faker.helpers.arrayElement(
              getProxyFactoryDeployments({
                version,
                chainId,
              }),
            );
            const data = createProxyWithNonceEncoder()
              .with('singleton', getAddress(singleton))
              .with(
                'initializer',
                setupEncoder().with('owners', owners).encode(),
              )
              .encode();
            const taskId = faker.string.uuid();
            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                default:
                  return rejectAsNotASafe(url);
              }
            });
            networkService.post.mockImplementation(({ url }) => {
              switch (url) {
                case `${relayUrl}/safe-transactions`:
                  return Promise.resolve({
                    data: rawify({ taskId }),
                    status: 201,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            await request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({
                version,
                to,
                data,
              });

            for (const owner of owners) {
              await request(app.getHttpServer())
                .get(`/v1/chains/${chain.chainId}/relay/${owner}`)
                .expect(({ body }) => {
                  expect(body).toMatchObject({
                    remaining: 4,
                  });
                });
            }
          },
        );
      });

      it('should return 409 and count once when a signed execTransaction is relayed again before it executes', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const taskId = faker.string.uuid();
        // Also what a successful execTransaction returns.
        ethCall.mockResolvedValue({ data: toHex(1, { size: 32 }) });
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockResolvedValue({
          data: rawify({ taskId }),
          status: 201,
        });
        const relay = () =>
          request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              version: faker.system.semver(),
              to: safeAddress,
              data: execTransactionEncoder().encode(),
            });

        await relay().expect(201);
        await relay()
          .expect(409)
          .expect(({ body }) => {
            expect(body).toEqual({
              code: 'RELAY_ALREADY_IN_PROGRESS',
              message: `A relay for ${safeAddress} was already submitted. Please try again in a few minutes.`,
              statusCode: 409,
            });
          });

        expect(networkService.post).toHaveBeenCalledTimes(1);
      });

      it.each([
        {
          outcome: 'would revert',
          error: new ExecutionRevertedError({
            message: 'execution reverted: GS026',
          }),
          status: 422,
          body: { code: 'SIMULATION_FAILED' },
        },
        {
          outcome: 'cannot be checked',
          error: new Error(faker.lorem.sentence()),
          status: 503,
          body: {},
        },
      ])(
        'should return $status and not use the limit when an execTransaction $outcome',
        async ({ error, status, body: expectedBody }) => {
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          ethCall.mockRejectedValue(error);
          networkService.get.mockImplementation(({ url }) => {
            switch (url) {
              case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                return Promise.resolve({ data: rawify(chain), status: 200 });
              case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                return Promise.resolve({ data: rawify(safe), status: 200 });
              default:
                return Promise.reject(`No matching rule for url: ${url}`);
            }
          });

          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              version: faker.system.semver(),
              to: safeAddress,
              data: execTransactionEncoder().encode(),
              acceptUnverifiedSimulation: true,
            })
            .expect(status)
            .expect(({ body }) => {
              expect(body).toMatchObject(expectedBody);
            });

          expect(networkService.post).not.toHaveBeenCalled();
          await request(app.getHttpServer())
            .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
            .expect(({ body }) => {
              expect(body).toMatchObject({ remaining: relayLimit });
            });
        },
      );

      it('should handle both checksummed and non-checksummed addresses', async () => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const nonChecksummedAddress = safe.address.toLowerCase();
        const checksummedSafeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        const taskId = faker.string.uuid();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${nonChecksummedAddress}/`:
            case `${chain.transactionService}/api/v1/safes/${checksummedSafeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        for (const address of [nonChecksummedAddress, checksummedSafeAddress]) {
          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              to: address,
              data,
              version,
            });
        }

        await request(app.getHttpServer())
          .get(`/v1/chains/${chain.chainId}/relay/${nonChecksummedAddress}`)
          .expect(({ body }) => {
            expect(body).toMatchObject({
              remaining: 3,
            });
          });
        await request(app.getHttpServer())
          .get(`/v1/chains/${chain.chainId}/relay/${checksummedSafeAddress}`)
          .expect(({ body }) => {
            expect(body).toMatchObject({
              remaining: 3,
            });
          });
      });

      it('should not rate limit the same address on different chains', async () => {
        // Pick any other chainId and configure it as DAILY_LIMIT so the GET
        // endpoint also routes through the DailyLimitRelayer.
        const otherChains = nonnoFeeCampaignChainIds.filter(
          (id) => id !== chainId,
        );
        const differentChainId = faker.helpers.arrayElement(otherChains);
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const differentChain = chainBuilder()
          .with('chainId', differentChainId)
          .with(
            'relayer',
            relayerBuilder()
              .with('type', RelayerType.DAILY_LIMIT)
              .with('gasPaymentOptions', [GasPaymentOption.FREE_DAILY_LIMIT])
              .build(),
          )
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        const taskId = faker.string.uuid();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${safeConfigUrl}/api/v1/chains/${differentChainId}`:
              return Promise.resolve({
                data: rawify(differentChain),
                status: 200,
              });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return rejectAsNotASafe(url);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chain.chainId}/relay`)
          .send({
            to: safeAddress,
            data,
          });

        await request(app.getHttpServer())
          .get(`/v1/chains/${differentChainId}/relay/${safeAddress}`)
          .expect(({ body }) => {
            expect(body).toMatchObject({
              remaining: 5,
            });
          });
      });

      it('should return 429 if the rate limit is reached', async () => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        const taskId = faker.string.uuid();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        for (const _ of Array.from({ length: 5 })) {
          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              to: safeAddress,
              data,
              version,
            });
        }

        await request(app.getHttpServer())
          .post(`/v1/chains/${chain.chainId}/relay`)
          .send({
            to: safeAddress,
            data,
            version,
          })
          .expect(429)
          .expect({
            message: `Relay limit reached for ${safeAddress}`,
            statusCode: 429,
          });
      });

      it('should relay at most the limit when requests run concurrently', async () => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId: faker.string.uuid() }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        const excess = faker.number.int({ min: 1, max: 5 });

        const responses = await Promise.all(
          Array.from({ length: relayLimit + excess }, () =>
            request(app.getHttpServer())
              .post(`/v1/chains/${chain.chainId}/relay`)
              .send({ to: safeAddress, data, version }),
          ),
        );

        expect(responses.filter(({ status }) => status === 201)).toHaveLength(
          relayLimit,
        );
        expect(responses.filter(({ status }) => status === 429)).toHaveLength(
          excess,
        );
      });

      it.each([
        {
          outcome: 'not count a relay the provider refused',
          rejection: (url: string): Error =>
            new NetworkResponseError(
              new URL(url),
              { status: 422 } as Response,
              { message: faker.lorem.sentence() },
            ),
          status: 422,
          used: 0,
        },
        {
          outcome: 'keep counting a relay that timed out',
          rejection: (url: string): Error =>
            new NetworkRequestError(
              new URL(url),
              new Error(faker.lorem.sentence()),
            ),
          status: 503,
          used: 1,
        },
      ])('should $outcome', async ({ rejection, status, used }) => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.reject(rejection(url));
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chain.chainId}/relay`)
          .send({ to: safeAddress, data, version })
          .expect(status);

        await request(app.getHttpServer())
          .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
          .expect(({ body }) => {
            expect(body).toMatchObject({ remaining: relayLimit - used });
          });
      });
    });
    describe('GET /v1/chains/:chainId/relay/status/:taskId', () => {
      it('should return task status with receipt', async () => {
        const taskId = faker.string.numeric({ length: 73 });
        const transactionHash = faker.string.hexadecimal({ length: 64 });
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions/${taskId}/status`:
              return Promise.resolve({
                data: rawify({ taskId, status: 200, transactionHash }),
                status: 200,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/status/${taskId}`)
          .expect(200)
          .expect({
            status: 200,
            receipt: { transactionHash },
          });
      });

      it('should return task status without receipt (pending)', async () => {
        const taskId = faker.string.numeric({ length: 73 });
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions/${taskId}/status`:
              return Promise.resolve({
                data: rawify({ taskId, status: 100 }),
                status: 200,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/status/${taskId}`)
          .expect(200)
          .expect({
            status: 100,
          });
      });

      it('should forward error from relay provider', async () => {
        const taskId = faker.string.numeric({ length: 73 });
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions/${taskId}/status`:
              return Promise.reject(new Error('Task not found'));
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/status/${taskId}`)
          .expect(503);
      });

      it.each([
        ['path traversal', '../../admin'],
        ['query injection', 'task?logs=true'],
        ['empty', ' '],
      ])(
        'should reject a %s taskId without calling the relay provider',
        async (_, taskId) => {
          await request(app.getHttpServer())
            .get(
              `/v1/chains/${chainId}/relay/status/${encodeURIComponent(taskId)}`,
            )
            .expect(422);

          expect(networkService.get).not.toHaveBeenCalledWith(
            expect.objectContaining({
              url: expect.stringContaining('/safe-transactions/'),
            }),
          );
        },
      );

      it('should reject an over-length chainId without calling the relay provider', async () => {
        const overLengthChainId = faker.string.numeric({
          length: CHAIN_ID_MAXLENGTH + 1,
        });
        const taskId = faker.string.numeric({ length: 73 });

        await request(app.getHttpServer())
          .get(`/v1/chains/${overLengthChainId}/relay/status/${taskId}`)
          .expect(422);

        expect(networkService.get).not.toHaveBeenCalledWith(
          expect.objectContaining({
            url: expect.stringContaining('/safe-transactions/'),
          }),
        );
      });
    });

    describe('GET /v1/chains/:chainId/relay/:safeAddress', () => {
      it('should return the limit and remaining relay attempts', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safeAddress = faker.finance.ethereumAddress();
        networkService.get.mockImplementation(({ url }) => {
          if (url === `${safeConfigUrl}/api/v1/chains/${chainId}`) {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          return rejectAsNotASafe(url);
        });
        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
          .expect(200)
          .expect({ remaining: relayLimit, limit: relayLimit });
      });

      it('should return the creations left for an owner that is a Safe when asked for them', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const address = getAddress(safe.address);
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${address}/`:
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        await cacheService.hIncrementIfBelow(
          CacheRouter.getRelayCreationCacheDir({ chainId, address }),
          relayLimit,
          faker.number.int({ min: 60, max: 3_600 }),
        );
        const path = `/v1/chains/${chainId}/relay/${address}`;

        await request(app.getHttpServer())
          .get(path)
          .expect(200)
          .expect({ remaining: relayLimit, limit: relayLimit });
        await request(app.getHttpServer())
          .get(`${path}?creation=true`)
          .expect(200)
          .expect({ remaining: relayLimit - 1, limit: relayLimit });
      });

      it('should return 422 when creation is not a boolean', async () => {
        await request(app.getHttpServer())
          .get(
            `/v1/chains/${chainId}/relay/${faker.finance.ethereumAddress()}?creation=${faker.string.alpha(5)}`,
          )
          .expect(422);
      });

      it('should accept safeTxHash query parameter and return relay limits', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safeAddress = faker.finance.ethereumAddress();
        const safeTxHash = faker.string.hexadecimal({
          length: 64,
          casing: 'lower',
        }) as Hex;
        networkService.get.mockImplementation(({ url }) => {
          if (url === `${safeConfigUrl}/api/v1/chains/${chainId}`) {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          return rejectAsNotASafe(url);
        });
        await request(app.getHttpServer())
          .get(
            `/v1/chains/${chainId}/relay/${safeAddress}?safeTxHash=${safeTxHash}`,
          )
          .expect(200)
          .expect({ remaining: relayLimit, limit: relayLimit });
      });

      it('should not return negative limits if more requests were made than the limit', async () => {
        // Version supported by all contracts
        const version = '1.3.0';
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        const taskId = faker.string.uuid();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        for (const _ of Array.from({ length: 6 })) {
          await request(app.getHttpServer())
            .post(`/v1/chains/${chain.chainId}/relay`)
            .send({
              to: safeAddress,
              data,
              version,
            });
        }

        await request(app.getHttpServer())
          .get(`/v1/chains/${chain.chainId}/relay/${safeAddress}`)
          .expect(200)
          .expect({
            // Not negative
            remaining: 0,
            limit: relayLimit,
          });
      });
    });
  });

  describe('Undecodable calldata', () => {
    it('should return 422 creating an official Safe with an undecodable initializer', async () => {
      const chainId = faker.helpers.arrayElement(
        supportedChainIds.filter((candidate) =>
          SAFE_VERSIONS[candidate].some((version) =>
            PROXY_FACTORY_VERSIONS[candidate].includes(version),
          ),
        ),
      );
      const version = faker.helpers.arrayElement(
        SAFE_VERSIONS[chainId].filter((candidate) =>
          PROXY_FACTORY_VERSIONS[chainId].includes(candidate),
        ),
      );
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('relayer', relayerForChainId(chainId))
        .build();
      const data = createProxyWithNonceEncoder()
        .with(
          'singleton',
          faker.helpers.arrayElement(
            getSafeSingletonDeployments({ version, chainId }),
          ),
        )
        .with('initializer', '0x00000000')
        .encode();
      const to = faker.helpers.arrayElement(
        getProxyFactoryDeployments({ version, chainId }),
      );
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to, data })
        .expect(422)
        .expect({
          message:
            'Invalid transfer. The proposed transfer is not an execTransaction/multiSend to another party or createProxyWithNonce call.',
          statusCode: 422,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });
  });

  describe('Gas payment options', () => {
    // Version supported by all contracts
    const version = '1.3.0';
    let chainId: string;

    beforeEach(() => {
      chainId = faker.helpers.arrayElement(dailyLimitChainIds);
    });

    it('should route on the listed options, not on the relayer type', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with(
          'relayer',
          relayerBuilder()
            .with('type', RelayerType.RELAY_FEE)
            .with('gasPaymentOptions', [GasPaymentOption.FREE_DAILY_LIMIT])
            .with('enableTenderlySimulationBeforeRelay', false)
            .build(),
        )
        .build();
      const safe = safeBuilder().build();
      const safeAddress = getAddress(safe.address);
      const data = execTransactionEncoder()
        .with('value', faker.number.bigInt())
        .encode();
      const taskId = faker.string.uuid();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
            // Official mastercopy
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        switch (url) {
          case `${relayUrl}/safe-transactions`:
            return Promise.resolve({ data: rawify({ taskId }), status: 201 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to: safeAddress, data })
        .expect(201)
        .expect({ taskId });
      await request(app.getHttpServer())
        .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
        .expect(200)
        .expect({ remaining: relayLimit - 1, limit: relayLimit });
    });

    it('should return 403 for a Safe creation the chain does not sponsor', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with(
          'relayer',
          relayerBuilder()
            .with('gasPaymentOptions', [GasPaymentOption.FREE_DAILY_LIMIT])
            .with('safeCreationSponsored', false)
            .build(),
        )
        .build();
      const to = faker.helpers.arrayElement(
        getProxyFactoryDeployments({ version, chainId }),
      );
      const singleton = faker.helpers.arrayElement(
        getSafeSingletonDeployments({ version, chainId }),
      );
      const data = createProxyWithNonceEncoder()
        .with('singleton', getAddress(singleton))
        .encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to, data })
        .expect(403)
        .expect({
          message: 'No relayer defined',
          statusCode: 403,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should return 409 for a refunding execTransaction when PAY_FROM_SAFE is not listed', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('relayer', relayerForChainId(chainId))
        .build();
      const safe = safeBuilder().build();
      const safeAddress = getAddress(safe.address);
      const data = execTransactionEncoder()
        .with('value', faker.number.bigInt())
        .with('gasPrice', faker.number.bigInt({ min: BigInt(1) }))
        .encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
            // Official mastercopy
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to: safeAddress, data })
        .expect(409)
        .expect({
          code: 'GAS_PAYMENT_OPTION_UNAVAILABLE',
          message:
            'Gas payment option PAY_FROM_SAFE is unavailable: NOT_LISTED',
          statusCode: 409,
          requested: GasPaymentOption.PAY_FROM_SAFE,
          reason: 'NOT_LISTED',
          available: chain.relayer?.gasPaymentOptions,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should return 409 for a refunding execTransaction on a chain without a relayer', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('relayer', null)
        .build();
      const safe = safeBuilder().build();
      const safeAddress = getAddress(safe.address);
      const data = execTransactionEncoder()
        .with('value', faker.number.bigInt())
        .with('gasPrice', faker.number.bigInt({ min: BigInt(1) }))
        .encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
            // Official mastercopy
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to: safeAddress, data })
        .expect(409)
        .expect({
          code: 'GAS_PAYMENT_OPTION_UNAVAILABLE',
          message:
            'Gas payment option PAY_FROM_SAFE is unavailable: NO_RELAYER',
          statusCode: 409,
          requested: GasPaymentOption.PAY_FROM_SAFE,
          reason: 'NO_RELAYER',
          available: [],
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should return 409 for a MultiSend carrying a refunding execTransaction when PAY_FROM_SAFE is not listed', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('relayer', relayerForChainId(chainId))
        .build();
      const safe = safeBuilder().build();
      const safeAddress = getAddress(safe.address);
      const to = getAddress(
        faker.helpers.arrayElement(
          getMultiSendCallOnlyDeployments({ version, chainId }),
        ),
      );
      const data = multiSendEncoder()
        .with(
          'transactions',
          multiSendTransactionsEncoder(
            faker.helpers
              .shuffle([BigInt(0), faker.number.bigInt({ min: BigInt(1) })])
              .map((gasPrice) => ({
                operation: 0,
                to: safeAddress,
                value: BigInt(0),
                data: execTransactionEncoder()
                  .with('value', faker.number.bigInt())
                  .with('gasPrice', gasPrice)
                  .encode(),
              })),
          ),
        )
        .encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
            // Official mastercopy
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        switch (url) {
          case `${relayUrl}/safe-transactions`:
            return Promise.resolve({
              data: rawify({ taskId: faker.string.uuid() }),
              status: 201,
            });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to, data })
        .expect(409)
        .expect({
          code: 'GAS_PAYMENT_OPTION_UNAVAILABLE',
          message:
            'Gas payment option PAY_FROM_SAFE is unavailable: NOT_LISTED',
          statusCode: 409,
          requested: GasPaymentOption.PAY_FROM_SAFE,
          reason: 'NOT_LISTED',
          available: chain.relayer?.gasPaymentOptions,
        });
      expect(networkService.post).not.toHaveBeenCalledWith(
        expect.objectContaining({ url: `${relayUrl}/safe-transactions` }),
      );
    });

    it('should return 422 for a MultiSend cut after a refunding execTransaction, before choosing a gas payment option', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('relayer', relayerForChainId(chainId))
        .build();
      const to = getAddress(
        faker.helpers.arrayElement(
          getMultiSendCallOnlyDeployments({ version, chainId }),
        ),
      );
      const transaction = {
        operation: 0,
        to: getAddress(faker.finance.ethereumAddress()),
        value: BigInt(0),
        data: execTransactionEncoder()
          .with('gasPrice', faker.number.bigInt({ min: BigInt(1) }))
          .encode(),
      };
      const first = multiSendTransactionsEncoder([transaction]);
      // Cut inside the second transaction's header
      const transactions = slice(
        multiSendTransactionsEncoder([transaction, transaction]),
        0,
        size(first) + faker.number.int({ min: 1, max: 84 }),
      );
      const data = multiSendEncoder()
        .with('transactions', transactions)
        .encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to, data })
        .expect(422)
        .expect({
          message:
            'Invalid multiSend call. The batch is not all execTransaction calls to same address.',
          statusCode: 422,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should return 422 for an empty MultiSend batch on a PAY_FROM_SAFE-only chain', async () => {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with(
          'relayer',
          relayerBuilder()
            .with('type', RelayerType.RELAY_FEE)
            .with('gasPaymentOptions', [GasPaymentOption.PAY_FROM_SAFE])
            .build(),
        )
        .build();
      const to = getAddress(
        faker.helpers.arrayElement(
          getMultiSendCallOnlyDeployments({ version, chainId }),
        ),
      );
      const data = multiSendEncoder().with('transactions', '0x').encode();
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains/${chainId}`:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          default:
            return Promise.reject(`No matching rule for url: ${url}`);
        }
      });

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/relay`)
        .send({ version, to, data })
        .expect(422)
        .expect({
          message:
            'Invalid multiSend call. The batch is not all execTransaction calls to same address.',
          statusCode: 422,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    describe('with no free option listed', () => {
      let chain: Chain;

      beforeEach(() => {
        chain = chainBuilder()
          .with('chainId', chainId)
          .with(
            'relayer',
            relayerBuilder()
              .with('type', RelayerType.DAILY_LIMIT)
              .with(
                'gasPaymentOptions',
                faker.helpers.arrayElements(
                  [
                    GasPaymentOption.PAY_FROM_SAFE,
                    GasPaymentOption.SUBSCRIPTION,
                  ],
                  { min: 0, max: 2 },
                ),
              )
              .build(),
          )
          .build();
      });

      it('should return 403 for a gasless execTransaction', async () => {
        const safe = safeBuilder().build();
        const safeAddress = getAddress(safe.address);
        const data = execTransactionEncoder()
          .with('value', faker.number.bigInt())
          .encode();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
              // Official mastercopy
              return Promise.resolve({ data: rawify(safe), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chainId}/relay`)
          .send({ version, to: safeAddress, data })
          .expect(403)
          .expect({
            message: 'No relayer defined',
            statusCode: 403,
          });
        expect(networkService.post).not.toHaveBeenCalled();
      });

      it('should return 403 for the remaining relays', async () => {
        const safeAddress = getAddress(faker.finance.ethereumAddress());
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
          .expect(403)
          .expect({ message: 'No relayer defined', statusCode: 403 });
      });

      it('should return 403 for the remaining relays on a PAY_FROM_SAFE-only chain, without asking the fee service', async () => {
        const payFromSafeChain = chainBuilder()
          .with('chainId', chainId)
          .with(
            'relayer',
            relayerBuilder()
              .with('type', RelayerType.RELAY_FEE)
              .with('gasPaymentOptions', [GasPaymentOption.PAY_FROM_SAFE])
              .build(),
          )
          .build();
        const safeAddress = getAddress(faker.finance.ethereumAddress());
        const safeTxHash = faker.string.hexadecimal({ length: 64 });
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({
                data: rawify(payFromSafeChain),
                status: 200,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
          .query({ safeTxHash })
          .expect(403)
          .expect({ message: 'No relayer defined', statusCode: 403 });
        expect(networkService.get).not.toHaveBeenCalledWith(
          expect.objectContaining({
            url: expect.stringContaining('/can-relay'),
          }),
        );
      });
    });
  });

  describe('No-fee campaign tests', () => {
    describe.each(noFeeCampaignSupportedChainIds)(
      'No-fee campaign tests [%s]',
      (chainId) => {
        const version = '1.3.0';

        it('should not relay when current time is less than no-fee campaign start', async () => {
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          const data = execTransactionEncoder()
            .with(
              'value',
              faker.number.bigInt({ min: BigInt(0), max: BigInt(1000000) }),
            )
            .encode();

          const noFeeConfig = configurationService.get(
            'relay.noFeeCampaign',
          ) as NoFeeCampaignConfiguration;
          const startsAtTimeStamp =
            noFeeConfig[Number.parseInt(chainId, 10)]?.startsAtTimeStamp;

          const beforeStartTime = startsAtTimeStamp - 100_000;
          vi.spyOn(Date, 'now').mockReturnValue(beforeStartTime);

          // Mock BalancesService to return sufficient token balance
          const tokenBalance = {
            tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
              ?.safeTokenAddress as string,
            balance: '100000000000000000000', // 100 tokens in wei
            fiatBalance: '100',
            fiatConversion: '1',
          };
          balancesService.getTokenBalance = vi
            .fn()
            .mockResolvedValue(tokenBalance);

          networkService.get.mockImplementation(({ url }) => {
            switch (url) {
              case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                return Promise.resolve({ data: rawify(chain), status: 200 });
              case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                return Promise.resolve({ data: rawify(safe), status: 200 });
              default:
                return Promise.reject(`No matching rule for url: ${url}`);
            }
          });

          await request(app.getHttpServer())
            .post(`/v1/chains/${chainId}/relay`)
            .send({
              to: safeAddress,
              data,
              version,
            })
            .expect(429)
            .expect({
              message: `Relay limit reached for ${safeAddress}`,
              statusCode: 429,
            });

          // Verify that BalancesService was is not called as we are before no-fee campaign
          expect(balancesService.getTokenBalance).toHaveBeenCalledTimes(0);

          // Restore Date.now mock
          vi.restoreAllMocks();
        });

        it('should not relay when current time is greater than no-fee campaign end', async () => {
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          const data = execTransactionEncoder()
            .with('value', faker.number.bigInt())
            .encode();

          const noFeeConfig = configurationService.get(
            'relay.noFeeCampaign',
          ) as NoFeeCampaignConfiguration;
          const endsAtTimeStamp =
            noFeeConfig[Number.parseInt(chainId, 10)]?.endsAtTimeStamp;

          const afterEndTime = endsAtTimeStamp + 100_000;
          vi.spyOn(Date, 'now').mockReturnValue(afterEndTime);

          // Mock BalancesService to return sufficient token balance
          const tokenBalance = {
            tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
              ?.safeTokenAddress as string,
            balance: '100000000000000000000', // 100 tokens in wei
            fiatBalance: '100',
            fiatConversion: '1',
          };
          balancesService.getTokenBalance = vi
            .fn()
            .mockResolvedValue(tokenBalance);

          networkService.get.mockImplementation(({ url }) => {
            switch (url) {
              case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                return Promise.resolve({ data: rawify(chain), status: 200 });
              case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                return Promise.resolve({ data: rawify(safe), status: 200 });
              default:
                return Promise.reject(`No matching rule for url: ${url}`);
            }
          });

          await request(app.getHttpServer())
            .post(`/v1/chains/${chainId}/relay`)
            .send({
              to: safeAddress,
              data,
              version,
            })
            .expect(429)
            .expect({
              message: `Relay limit reached for ${safeAddress}`,
              statusCode: 429,
            });

          // Verify that BalancesService was called to get token balance
          expect(balancesService.getTokenBalance).toHaveBeenCalledTimes(0);

          await request(app.getHttpServer())
            .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
            .expect(200)
            .expect({ remaining: 0, limit: 0 });

          // Restore Date.now mock
          vi.restoreAllMocks();
        });

        it('should not relay transaction when token balance is zero', async () => {
          const chain = chainBuilder()
            .with('chainId', chainId)
            .with('relayer', relayerForChainId(chainId))
            .build();
          const safe = safeBuilder().build();
          const safeAddress = getAddress(safe.address);
          const data = execTransactionEncoder()
            .with('value', faker.number.bigInt())
            .encode();

          // Mock BalancesService to return null balance (zero)
          balancesService.getTokenBalance = vi.fn().mockResolvedValue(null);

          networkService.get.mockImplementation(({ url }) => {
            switch (url) {
              case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                return Promise.resolve({ data: rawify(chain), status: 200 });
              case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                return Promise.resolve({ data: rawify(safe), status: 200 });
              default:
                return Promise.reject(`No matching rule for url: ${url}`);
            }
          });

          await request(app.getHttpServer())
            .post(`/v1/chains/${chainId}/relay`)
            .send({
              to: safeAddress,
              data,
              version,
            })
            .expect(429)
            .expect({
              message: `Relay limit reached for ${safeAddress}`,
              statusCode: 429,
            });

          const noFeeConfig = configurationService.get(
            'relay.noFeeCampaign',
          ) as NoFeeCampaignConfiguration;
          const tokenAddress = noFeeConfig[Number.parseInt(chainId, 10)]
            ?.safeTokenAddress as string;

          // Verify that BalancesService was called to get token balance
          expect(balancesService.getTokenBalance).toHaveBeenCalledWith({
            chainId,
            safeAddress,
            fiatCode: 'USD',
            tokenAddress,
          });

          await request(app.getHttpServer())
            .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
            .expect(200)
            .expect({ remaining: 0, limit: 0 });
        });

        describe('Token balance-based relay limits', () => {
          const tokenBalanceScenarios = [
            {
              tokens: faker.number.bigInt({
                min: 0,
                max: getScaledBalance(99),
              }),
              expectedLimit: 0,
            },
            {
              tokens: faker.number.bigInt({
                min: getScaledBalance(100),
                max: getScaledBalance(500),
              }),
              expectedLimit: 1,
            },
            {
              tokens: faker.number.bigInt({
                min: getScaledBalance(502),
                max: getScaledBalance(999),
              }),
              expectedLimit: 1,
            },
            {
              tokens: faker.number.bigInt({
                min: getScaledBalance(1000),
                max: getScaledBalance(5000),
              }),
              expectedLimit: 10,
            },
            {
              tokens: faker.number.bigInt({
                min: getScaledBalance(5001),
                max: getScaledBalance(9999),
              }),
              expectedLimit: 10,
            },
            {
              tokens: faker.number.bigInt({
                min: getScaledBalance(10000),
                max: getScaledBalance(Number.MAX_SAFE_INTEGER),
              }),
              expectedLimit: 100,
            },

            // Edge cases
            {
              tokens: getScaledBalance(100) - BigInt(1),
              expectedLimit: 0,
            },
            {
              tokens: getScaledBalance(100),
              expectedLimit: 1,
            },
            {
              tokens: getScaledBalance(1000) - BigInt(1),
              expectedLimit: 1,
            },
            {
              tokens: getScaledBalance(1000),
              expectedLimit: 10,
            },

            {
              tokens: getScaledBalance(10000) - BigInt(1),
              expectedLimit: 10,
            },

            {
              tokens: getScaledBalance(10000),
              expectedLimit: 100,
            },
          ];

          describe.each(tokenBalanceScenarios)(
            'Token balance scenarios',
            ({ tokens, expectedLimit }) => {
              it(`should set relay limit to ${expectedLimit} for ${tokens} tokens`, async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);

                const noFeeConfig = configurationService.get(
                  'relay.noFeeCampaign',
                ) as NoFeeCampaignConfiguration;
                const tokenAddress = noFeeConfig[Number.parseInt(chainId, 10)]
                  ?.safeTokenAddress as string;

                // Mock BalancesService based on token amount
                const tokenBalance =
                  tokens > 0
                    ? {
                        tokenAddress,
                        balance: tokens.toString(),
                        fiatBalance: tokens.toString(),
                        fiatConversion: '1',
                        tokenInfo: {
                          decimals: 18,
                          symbol: 'SAFE',
                          name: 'Safe Token',
                        },
                      }
                    : null;

                balancesService.getTokenBalance = vi
                  .fn()
                  .mockResolvedValue(tokenBalance);

                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                // Check relay limits endpoint
                await request(app.getHttpServer())
                  .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
                  .expect(200)
                  .expect({
                    remaining: expectedLimit,
                    limit: expectedLimit,
                  });

                // Verify that BalancesService was called to get token balance
                expect(balancesService.getTokenBalance).toHaveBeenCalledWith({
                  chainId,
                  safeAddress,
                  fiatCode: 'USD',
                  tokenAddress,
                });
              });
            },
          );
        });

        describe('Relay count based on token balance', () => {
          const values = [
            {
              balanceMin: 100,
              balanceMax: 999,
              expectedLimit: 1,
              expectedRemaining: 0,
            },
            {
              balanceMin: 1000,
              balanceMax: 9999,
              expectedLimit: 10,
              expectedRemaining: 9,
            },
            {
              balanceMin: 10000,
              balanceMax: Number.MAX_SAFE_INTEGER,
              expectedLimit: 100,
              expectedRemaining: 99,
            },
          ];

          describe.each(values)(
            'should set relay limits based on token balance',
            ({ balanceMin, balanceMax, expectedLimit, expectedRemaining }) => {
              it(`should relay a transaction when token between [${balanceMin}] and [${balanceMax}]`, async () => {
                const chain = chainBuilder()
                  .with('chainId', chainId)
                  .with('relayer', relayerForChainId(chainId))
                  .build();
                const safe = safeBuilder().build();
                const safeAddress = getAddress(safe.address);
                const data = execTransactionEncoder()
                  .with('value', faker.number.bigInt())
                  .encode();

                const noFeeConfig = configurationService.get(
                  'relay.noFeeCampaign',
                ) as NoFeeCampaignConfiguration;
                // Mock BalancesService to return sufficient token balance
                const tokenBalance = {
                  tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
                    ?.safeTokenAddress as string,
                  balance: (
                    faker.number.bigInt({ min: balanceMin, max: balanceMax }) *
                    BigInt(10 ** 18)
                  ).toString(),
                  fiatBalance: '100',
                  fiatConversion: '1',
                  tokenInfo: {
                    decimals: 18, // Required for token balance calculation
                    symbol: 'SAFE',
                    name: 'Safe Token',
                  },
                };

                balancesService.getTokenBalance = vi
                  .fn()
                  .mockResolvedValue(tokenBalance);

                const taskId = faker.string.uuid();

                networkService.get.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                      return Promise.resolve({
                        data: rawify(chain),
                        status: 200,
                      });
                    case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                      return Promise.resolve({
                        data: rawify(safe),
                        status: 200,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                // Mock the relay API call
                networkService.post.mockImplementation(({ url }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                });

                await request(app.getHttpServer())
                  .post(`/v1/chains/${chainId}/relay`)
                  .send({
                    to: safeAddress,
                    data,
                    version,
                  })
                  .expect(201)
                  .expect({ taskId });

                const tokenAddress = noFeeConfig[Number.parseInt(chainId, 10)]
                  ?.safeTokenAddress as string;

                // Verify that BalancesService was called to get token balance
                expect(balancesService.getTokenBalance).toHaveBeenCalledWith({
                  chainId,
                  safeAddress,
                  fiatCode: 'USD',
                  tokenAddress,
                });

                await request(app.getHttpServer())
                  .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
                  .expect(200)
                  .expect({
                    remaining: expectedRemaining,
                    limit: expectedLimit,
                  });

                // Restore mocks
                vi.restoreAllMocks();
              });
            },
          );
        });

        describe('Gas limit handling', () => {
          const gasLimitScenarios = [
            {
              description: 'should relay with undefined gasLimit',
              gasLimit: undefined,
            },
            {
              description:
                'should use provided gasLimit when it is less than maxGasLimit',
              gasLimit: (maxGasLimit: number): number =>
                Math.max(1, maxGasLimit - 50000), // Below max by 50k, ensure it's positive
            },
          ];

          describe.each(gasLimitScenarios)('$description', ({ gasLimit }) => {
            it('should handle gas limit correctly', async () => {
              const chain = chainBuilder()
                .with('chainId', chainId)
                .with('relayer', relayerForChainId(chainId))
                .build();
              const safe = safeBuilder().build();
              const safeAddress = getAddress(safe.address);
              const data = execTransactionEncoder()
                .with('value', faker.number.bigInt())
                .encode();

              const noFeeConfig = configurationService.get(
                'relay.noFeeCampaign',
              ) as NoFeeCampaignConfiguration;

              const maxGasLimit =
                noFeeConfig[Number.parseInt(chainId, 10)]?.maxGasLimit;
              const actualGasLimit =
                typeof gasLimit === 'function'
                  ? gasLimit(maxGasLimit)
                  : gasLimit;

              // Mock BalancesService to return sufficient token balance
              const tokenBalance = {
                tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
                  ?.safeTokenAddress as string,
                balance: getScaledBalance(1000).toString(), // 1000 tokens
                fiatBalance: '1000',
                fiatConversion: '1',
                tokenInfo: {
                  decimals: 18,
                  symbol: 'SAFE',
                  name: 'Safe Token',
                },
              };

              balancesService.getTokenBalance = vi
                .fn()
                .mockResolvedValue(tokenBalance);

              const taskId = faker.string.uuid();

              networkService.get.mockImplementation(({ url }) => {
                switch (url) {
                  case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                    return Promise.resolve({
                      data: rawify(chain),
                      status: 200,
                    });
                  case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                    return Promise.resolve({
                      data: rawify(safe),
                      status: 200,
                    });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });

              // Mock the relay API call and capture the request
              let relayApiCall: Record<string, unknown> = {};
              networkService.post.mockImplementation(
                ({ url, data: postData }) => {
                  switch (url) {
                    case `${relayUrl}/safe-transactions`:
                      relayApiCall = (postData ?? {}) as Record<
                        string,
                        unknown
                      >;
                      return Promise.resolve({
                        data: rawify({ taskId }),
                        status: 201,
                      });
                    default:
                      return Promise.reject(`No matching rule for url: ${url}`);
                  }
                },
              );

              const requestBody: Record<string, string> = {
                to: safeAddress,
                data,
                version,
              };

              // Only add gasLimit to request if it's defined
              if (actualGasLimit !== undefined) {
                requestBody.gasLimit = actualGasLimit.toString();
              }

              await request(app.getHttpServer())
                .post(`/v1/chains/${chainId}/relay`)
                .send(requestBody)
                .expect(201)
                .expect({ taskId });

              // gasLimit should not be forwarded to the relay provider
              expect(relayApiCall).not.toHaveProperty('gasLimit');
            });
          });

          it('reject tx exceeding maxGasLimit', async () => {
            const chain = chainBuilder()
              .with('chainId', chainId)
              .with('relayer', relayerForChainId(chainId))
              .build();
            const safe = safeBuilder().build();
            const safeAddress = getAddress(safe.address);
            const data = execTransactionEncoder()
              .with('value', faker.number.bigInt())
              .encode();

            const noFeeConfig = configurationService.get(
              'relay.noFeeCampaign',
            ) as NoFeeCampaignConfiguration;

            // Mock BalancesService to return sufficient token balance
            const tokenBalance = {
              tokenAddress: noFeeConfig[Number.parseInt(chainId, 10)]
                ?.safeTokenAddress as string,
              balance: getScaledBalance(1000).toString(), // 1000 tokens
              fiatBalance: '1000',
              fiatConversion: '1',
              tokenInfo: {
                decimals: 18,
                symbol: 'SAFE',
                name: 'Safe Token',
              },
            };

            balancesService.getTokenBalance = vi
              .fn()
              .mockResolvedValue(tokenBalance);

            networkService.get.mockImplementation(({ url }) => {
              switch (url) {
                case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                  return Promise.resolve({
                    data: rawify(chain),
                    status: 200,
                  });
                case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                  return Promise.resolve({
                    data: rawify(safe),
                    status: 200,
                  });
                default:
                  return Promise.reject(`No matching rule for url: ${url}`);
              }
            });

            const requestBody: Record<string, string> = {
              to: safeAddress,
              data,
              version,
              gasLimit: (
                noFeeConfig[Number.parseInt(chainId, 10)]?.maxGasLimit + 100_000
              ).toString(),
            };

            await request(app.getHttpServer())
              .post(`/v1/chains/${chainId}/relay`)
              .send(requestBody)
              .expect(422);
          });

          it.each([
            {
              outcome: 'is estimated above maxGasLimit without a gasLimit',
              estimate: (max: number) => Promise.resolve(BigInt(max) + 1n),
              gasLimit: undefined,
              status: 422,
              body: { code: 'MAX_GAS_LIMIT_EXCEEDED' },
            },
            {
              outcome:
                'is estimated above maxGasLimit with a gasLimit below it',
              estimate: (max: number) => Promise.resolve(BigInt(max) + 1n),
              gasLimit: '1',
              status: 422,
              body: { code: 'MAX_GAS_LIMIT_EXCEEDED' },
            },
            {
              outcome: 'cannot be estimated',
              estimate: () => Promise.reject(new Error(faker.lorem.sentence())),
              gasLimit: '1',
              status: 503,
              body: {},
            },
          ])(
            'should return $status and not use the limit when a transaction $outcome',
            async ({ estimate, gasLimit, status, body: expectedBody }) => {
              const chain = chainBuilder()
                .with('chainId', chainId)
                .with('relayer', relayerForChainId(chainId))
                .build();
              const safe = safeBuilder().build();
              const safeAddress = getAddress(safe.address);
              const { maxGasLimit } =
                configurationService.getOrThrow<NoFeeCampaignConfiguration>(
                  'relay.noFeeCampaign',
                )[Number.parseInt(chainId, 10)];
              estimateGas.mockImplementation(() => estimate(maxGasLimit));
              balancesService.getTokenBalance = vi
                .fn()
                .mockResolvedValue({ balance: getScaledBalance(1000) });
              networkService.get.mockImplementation(({ url }) => {
                switch (url) {
                  case `${safeConfigUrl}/api/v1/chains/${chainId}`:
                    return Promise.resolve({
                      data: rawify(chain),
                      status: 200,
                    });
                  case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
                    return Promise.resolve({ data: rawify(safe), status: 200 });
                  default:
                    return Promise.reject(`No matching rule for url: ${url}`);
                }
              });

              await request(app.getHttpServer())
                .post(`/v1/chains/${chainId}/relay`)
                .send({
                  to: safeAddress,
                  data: execTransactionEncoder().encode(),
                  version,
                  gasLimit,
                })
                .expect(status)
                .expect(({ body }) => {
                  expect(body).toMatchObject(expectedBody);
                });

              expect(networkService.post).not.toHaveBeenCalled();
              await request(app.getHttpServer())
                .get(`/v1/chains/${chainId}/relay/${safeAddress}`)
                .expect(200)
                .expect(({ body }) => {
                  expect(body.limit).toBeGreaterThan(0);
                  expect(body.remaining).toBe(body.limit);
                });
            },
          );
        });
      },
    );
  });

  // End-to-end coverage for the createSigner branch added to
  // LimitAddressesMapper. The chosen chains exercise both routing paths:
  //   - '1' and '11155111' are in the test-config noFeeCampaign and would
  //     normally route through NoFeeCampaignRelayer. RelayManager overrides
  //     this for createSigner so passkey deployment isn't subject to the
  //     campaign's balance-based rules — these tests guard that override.
  //   - '10' falls through to DailyLimitRelayer (no override needed) and
  //     covers the non-campaign happy path.
  // beforeAll asserts factory presence so config drift fails loudly.
  describe.each(['1', '10', '11155111'])(
    'SafeWebAuthnSignerFactory: Chain %s',
    (chainId) => {
      let factoryAddresses: ReadonlyArray<string>;

      beforeAll(() => {
        expect(allSupportedChainIds).toContain(chainId);
        factoryAddresses = getSignerFactoryDeployments({ chainId });
        expect(factoryAddresses).not.toHaveLength(0);
      });

      it('should relay createSigner on an official SafeWebAuthnSignerFactory', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        // The createSigner branch doesn't consult the Safe version, so any
        // string suffices. Avoid SAFE_VERSIONS[chainId] which is keyed off the
        // suite's randomly-sampled supportedChainIds and may not contain our
        // hardcoded factory chains.
        const version = faker.system.semver();
        const to = getAddress(faker.helpers.arrayElement(factoryAddresses));
        const data = createSignerEncoder().encode();
        const taskId = faker.string.uuid();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });
        networkService.post.mockImplementation(({ url }) => {
          switch (url) {
            case `${relayUrl}/safe-transactions`:
              return Promise.resolve({
                data: rawify({ taskId }),
                status: 201,
              });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chainId}/relay`)
          .send({ version, to, data })
          .expect(201)
          .expect({ taskId });
      });

      it('should return 422 for createSigner on an unofficial SafeWebAuthnSignerFactory', async () => {
        const chain = chainBuilder()
          .with('chainId', chainId)
          .with('relayer', relayerForChainId(chainId))
          .build();
        // The createSigner branch doesn't consult the Safe version, so any
        // string suffices. Avoid SAFE_VERSIONS[chainId] which is keyed off the
        // suite's randomly-sampled supportedChainIds and may not contain our
        // hardcoded factory chains.
        const version = faker.system.semver();
        // Unofficial factory address
        const to = getAddress(faker.finance.ethereumAddress());
        const data = createSignerEncoder().encode();
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case `${safeConfigUrl}/api/v1/chains/${chainId}`:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            default:
              return Promise.reject(`No matching rule for url: ${url}`);
          }
        });

        await request(app.getHttpServer())
          .post(`/v1/chains/${chainId}/relay`)
          .send({ version, to, data })
          .expect(422)
          .expect({
            message: 'Unofficial SafeWebAuthnSignerFactory contract.',
            statusCode: 422,
          });
      });
    },
  );
});
