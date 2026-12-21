// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  type Address,
  encodePacked,
  getAddress,
  type Hex,
  keccak256,
  toBytes,
} from 'viem';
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
import { getAllMultiSendDeployments } from '#/domain/common/utils/deployments';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import {
  multiSendEncoder,
  multiSendTransactionsEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/multi-send-encoder.builder';
import { contractBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/contract.builder';
import { dataDecodedBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/data-decoded.builder';
import { erc20TransferEncoder } from '#/modules/relay/domain/contracts/__tests__/encoders/erc20-encoder.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import { setPreSignatureEncoder } from '#/modules/swaps/domain/contracts/__tests__/encoders/gp-v2-encoder.builder';
import {
  orderBuilder,
  toJson as orderToJson,
} from '#/modules/swaps/domain/entities/__tests__/order.builder';
import { tokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import { previewTransactionDtoBuilder } from '#/modules/transactions/routes/entities/__tests__/preview-transaction.dto.builder';
import { GPv2OrderHelper } from '#/modules/transactions/routes/helpers/gp-v2-order.helper';
import { rawify } from '#/validation/entities/raw.entity';

function orderUidOf(owner: Address): Hex {
  return encodePacked(
    ['bytes32', 'address', 'uint32'],
    [
      keccak256(toBytes(faker.string.hexadecimal({ length: 64 }))),
      owner,
      faker.number.int({ min: 1, max: 2 ** 32 - 1 }),
    ],
  );
}

describe('Preview transaction - CoW Swap - Transactions Controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let networkService: MockedObject<INetworkService>;
  let dataDecoderUrl: string;
  let swapsChainId: string;
  let swapsApiUrl: string;
  let swapsExplorerUrl: string;
  const swapsVerifiedApp = faker.company.buzzNoun();

  beforeEach(async () => {
    vi.resetAllMocks();

    const baseConfig = configuration();
    const testConfiguration: typeof configuration = () => ({
      ...baseConfig,
      swaps: {
        ...baseConfig.swaps,
        restrictApps: true,
        allowedApps: [swapsVerifiedApp],
      },
    });
    const moduleFixture = await createTestModule({
      config: testConfiguration,
    });

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    dataDecoderUrl = configurationService.getOrThrow('safeDataDecoder.baseUri');
    const swapApiConfig =
      configurationService.getOrThrow<Record<string, string>>('swaps.api');
    swapsChainId = faker.helpers.objectKey(swapApiConfig);
    swapsApiUrl = swapApiConfig[swapsChainId];
    swapsExplorerUrl = configurationService.getOrThrow(`swaps.explorerBaseUri`);
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app?.close();
  });

  describe('Swaps', () => {
    it('should preview a transaction', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const dataDecoded = dataDecodedBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
        .build();
      const buyToken = tokenBuilder().with('address', order.buyToken).build();
      const sellToken = tokenBuilder().with('address', order.sellToken).build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', GPv2OrderHelper.SettlementContractAddress)
        .with('data', preSignatureEncoder.encode())
        .with('value', '0')
        .with('operation', Operation.CALL)
        .build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      networkService.get.mockReset();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.resolve({
            data: rawify(orderToJson(order)),
            status: 200,
          });
        }
        if (
          url === `${chain.transactionService}/api/v1/tokens/${order.buyToken}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${order.sellToken}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockReset();
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect({
          txInfo: {
            type: 'SwapOrder',
            humanDescription: null,
            uid: order.uid,
            status: order.status,
            kind: order.kind,
            orderClass: order.class,
            validUntil: order.validTo,
            sellAmount: order.sellAmount.toString(),
            buyAmount: order.buyAmount.toString(),
            executedSellAmount: order.executedSellAmount.toString(),
            executedBuyAmount: order.executedBuyAmount.toString(),
            explorerUrl: `${swapsExplorerUrl}orders/${order.uid}`,
            executedFee: order.executedFee.toString(),
            executedFeeToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            sellToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            buyToken: {
              address: buyToken.address,
              decimals: buyToken.decimals,
              logoUri: buyToken.logoUri,
              name: buyToken.name,
              symbol: buyToken.symbol,
              trusted: buyToken.trusted,
            },
            receiver: order.receiver,
            owner: order.owner,
            fullAppData: JSON.parse(order.fullAppData as string),
          },
          txData: {
            hexData: previewTransactionDto.data,
            dataDecoded,
            to: {
              value: previewTransactionDto.to,
              name: contractResponse.displayName,
              logoUri: contractResponse.logoUrl,
            },
            value: previewTransactionDto.value,
            operation: previewTransactionDto.operation,
            trustedDelegateCallTarget: null,
            addressInfoIndex: null,
            tokenInfoIndex: null,
          },
        });
    });

    it('should preview a batched transaction', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
        .build();
      const buyToken = tokenBuilder().with('address', order.buyToken).build();
      const sellToken = tokenBuilder().with('address', order.sellToken).build();
      const swapTransaction = {
        operation: Operation.CALL,
        data: preSignatureEncoder.encode(),
        to: GPv2OrderHelper.SettlementContractAddress,
        value: BigInt(0),
      };
      const multiSendTransaction = multiSendEncoder().with(
        'transactions',
        multiSendTransactionsEncoder([swapTransaction]),
      );
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with(
          'to',
          faker.helpers.arrayElement(
            getAllMultiSendDeployments({ chainId: swapsChainId }),
          ),
        )
        .with('data', multiSendTransaction.encode())
        .with('value', '0')
        .with('operation', Operation.DELEGATE)
        .build();
      const dataDecoded = dataDecodedBuilder().with('parameters', []).build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .with('trustedForDelegateCall', true)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      const tokenResponse = tokenBuilder()
        .with('address', swapTransaction.to)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.resolve({
            data: rawify(orderToJson(order)),
            status: 200,
          });
        }
        if (
          url === `${chain.transactionService}/api/v1/tokens/${order.buyToken}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${order.sellToken}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
            `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}` ||
          url === `${dataDecoderUrl}/api/v1/contracts`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${swapTransaction.to}/`
        ) {
          return Promise.resolve({ data: rawify(tokenResponse), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect({
          txInfo: {
            type: 'SwapOrder',
            humanDescription: null,
            uid: order.uid,
            status: order.status,
            kind: order.kind,
            orderClass: order.class,
            validUntil: order.validTo,
            sellAmount: order.sellAmount.toString(),
            buyAmount: order.buyAmount.toString(),
            executedSellAmount: order.executedSellAmount.toString(),
            executedBuyAmount: order.executedBuyAmount.toString(),
            explorerUrl: `${swapsExplorerUrl}orders/${order.uid}`,
            executedFee: order.executedFee.toString(),
            executedFeeToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            sellToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            buyToken: {
              address: buyToken.address,
              decimals: buyToken.decimals,
              logoUri: buyToken.logoUri,
              name: buyToken.name,
              symbol: buyToken.symbol,
              trusted: buyToken.trusted,
            },
            receiver: order.receiver,
            owner: order.owner,
            fullAppData: JSON.parse(order.fullAppData as string),
          },
          txData: {
            hexData: previewTransactionDto.data,
            dataDecoded,
            to: {
              value: previewTransactionDto.to,
              name: contractResponse.displayName,
              logoUri: contractResponse.logoUrl,
            },
            value: previewTransactionDto.value,
            operation: previewTransactionDto.operation,
            trustedDelegateCallTarget: true,
            addressInfoIndex: null,
            tokenInfoIndex: null,
          },
        });
    });

    it.each([
      [
        'a native transfer',
        {
          to: getAddress(faker.finance.ethereumAddress()),
          value: faker.number.bigInt({ min: 1 }),
          data: '0x' as Hex,
        },
      ],
      [
        'a token transfer',
        {
          to: getAddress(faker.finance.ethereumAddress()),
          value: BigInt(0),
          data: erc20TransferEncoder().encode(),
        },
      ],
    ])(
      'should not preview a swap order batched with %s as a swap order',
      async (_, transfer) => {
        const chain = chainBuilder().with('chainId', swapsChainId).build();
        const safe = safeBuilder().build();
        const preSignatureEncoder = setPreSignatureEncoder()
          .with('orderUid', orderUidOf(safe.address))
          .with('signed', true);
        const order = orderBuilder()
          .with('uid', preSignatureEncoder.build().orderUid)
          .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
          .build();
        const multiSendTransaction = multiSendEncoder().with(
          'transactions',
          multiSendTransactionsEncoder([
            { operation: Operation.CALL, ...transfer },
            {
              operation: Operation.CALL,
              data: preSignatureEncoder.encode(),
              to: GPv2OrderHelper.SettlementContractAddress,
              value: BigInt(0),
            },
          ]),
        );
        const previewTransactionDto = previewTransactionDtoBuilder()
          .with(
            'to',
            faker.helpers.arrayElement(
              getAllMultiSendDeployments({ chainId: swapsChainId }),
            ),
          )
          .with('data', multiSendTransaction.encode())
          .with('value', '0')
          .with('operation', Operation.DELEGATE)
          .build();
        const dataDecoded = dataDecodedBuilder().with('parameters', []).build();
        const contractPageResponse = pageBuilder()
          .with('results', [
            contractBuilder().with('address', previewTransactionDto.to).build(),
          ])
          .build();
        networkService.get.mockImplementation(({ url }) => {
          if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
            return Promise.resolve({ data: rawify(chain), status: 200 });
          }
          if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
            return Promise.resolve({
              data: rawify(orderToJson(order)),
              status: 200,
            });
          }
          if (
            url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
          ) {
            return Promise.resolve({ data: rawify(safe), status: 200 });
          }
          if (url.startsWith(`${dataDecoderUrl}/api/v1/contracts/`)) {
            return Promise.resolve({
              data: rawify(contractPageResponse),
              status: 200,
            });
          }
          return Promise.reject(new Error(`Could not match ${url}`));
        });
        networkService.post.mockImplementation(({ url }) => {
          if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
            return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
          }
          return Promise.reject(new Error(`Could not match ${url}`));
        });

        await request(app.getHttpServer())
          .post(
            `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
          )
          .send(previewTransactionDto)
          .expect(200)
          .expect(({ body }) => {
            expect(body.txInfo.type).not.toBe('SwapOrder');
          });
      },
    );

    it('should return a "standard" transaction preview if order data is not available', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const dataDecoded = dataDecodedBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
        .build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', GPv2OrderHelper.SettlementContractAddress)
        .with('data', preSignatureEncoder.encode())
        .with('value', '0')
        .with('operation', Operation.CALL)
        .build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.reject({ status: 500 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });

    it('should return a "standard" transaction preview if buy token is not available', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const dataDecoded = dataDecodedBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
        .build();
      const sellToken = tokenBuilder().with('address', order.sellToken).build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', GPv2OrderHelper.SettlementContractAddress)
        .with('data', preSignatureEncoder.encode())
        .with('value', '0')
        .with('operation', Operation.CALL)
        .build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.resolve({
            data: rawify(orderToJson(order)),
            status: 200,
          });
        }
        if (
          url === `${chain.transactionService}/api/v1/tokens/${order.buyToken}/`
        ) {
          return Promise.reject({ status: 500 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${order.sellToken}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });

    it('should return a "standard" transaction preview if sell token is not available', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const dataDecoded = dataDecodedBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        .with('fullAppData', `{ "appCode": "${swapsVerifiedApp}" }`)
        .build();
      const buyToken = tokenBuilder().with('address', order.sellToken).build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', GPv2OrderHelper.SettlementContractAddress)
        .with('data', preSignatureEncoder.encode())
        .with('value', '0')
        .with('operation', Operation.CALL)
        .build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.resolve({
            data: rawify(orderToJson(order)),
            status: 200,
          });
        }
        if (
          url === `${chain.transactionService}/api/v1/tokens/${order.buyToken}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${order.sellToken}/`
        ) {
          return Promise.reject({ status: 500 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });

    it('should return a "standard" transaction preview if the swap app is restricted', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const safe = safeBuilder().build();
      const dataDecoded = dataDecodedBuilder().build();
      const preSignatureEncoder = setPreSignatureEncoder()
        .with('orderUid', orderUidOf(safe.address))
        .with('signed', true);
      const preSignature = preSignatureEncoder.build();
      const order = orderBuilder()
        .with('uid', preSignature.orderUid)
        // We don't use buzzNoun here as it can generate the same value as swapsVerifiedApp
        .with('fullAppData', `{ "appCode": "restricted app code" }`)
        .build();
      const buyToken = tokenBuilder().with('address', order.buyToken).build();
      const sellToken = tokenBuilder().with('address', order.sellToken).build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', GPv2OrderHelper.SettlementContractAddress)
        .with('data', preSignatureEncoder.encode())
        .with('value', '0')
        .with('operation', Operation.CALL)
        .build();
      const contractResponse = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPageResponse = pageBuilder()
        .with('results', [contractResponse])
        .build();
      networkService.get.mockReset();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/orders/${order.uid}`) {
          return Promise.resolve({
            data: rawify(orderToJson(order)),
            status: 200,
          });
        }
        if (
          url === `${chain.transactionService}/api/v1/tokens/${order.buyToken}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${order.sellToken}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${dataDecoderUrl}/api/v1/contracts/${contractResponse.address}`
        ) {
          return Promise.resolve({
            data: rawify(contractPageResponse),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });
  });

  describe('TWAPs', () => {
    const ComposableCowAddress = '0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74';

    /**
     * @see https://sepolia.etherscan.io/address/0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74
     */
    const safe = safeBuilder()
      .with('address', '0x31eaC7F0141837B266De30f4dc9aF15629Bd5381')
      .build();
    const data =
      '0x0d0d9800000000000000000000000000000000000000000000000000000000000000008000000000000000000000000052ed56da04309aca4c3fecc595298d80c2f16bac000000000000000000000000000000000000000000000000000000000000024000000000000000000000000000000000000000000000000000000000000000010000000000000000000000006cf1e9ca41f7611def408122793c358a3d11e5a500000000000000000000000000000000000000000000000000000019011f294a00000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000140000000000000000000000000be72e441bf55620febc26715db68d3494213d8cb000000000000000000000000fff9976782d46cc05630d1f6ebab18b2324d6b1400000000000000000000000031eac7f0141837b266de30f4dc9af15629bd538100000000000000000000000000000000000000000000000b941d039eed310b36000000000000000000000000000000000000000000000000087bbc924df9167e0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000007080000000000000000000000000000000000000000000000000000000000000000f7be7261f56698c258bf75f888d68a00c85b22fb21958b9009c719eb88aebda00000000000000000000000000000000000000000000000000000000000000000';
    const appDataHash =
      '0xf7be7261f56698c258bf75f888d68a00c85b22fb21958b9009c719eb88aebda0';
    const appData = { appCode: swapsVerifiedApp };
    const fullAppData = {
      fullAppData: JSON.stringify(appData),
    };
    const buyToken = tokenBuilder()
      .with('address', getAddress('0xfff9976782d46cc05630d1f6ebab18b2324d6b14'))
      .build();
    const sellToken = tokenBuilder()
      .with('address', getAddress('0xbe72e441bf55620febc26715db68d3494213d8cb'))
      .build();

    it('should preview a transaction', async () => {
      vi.useFakeTimers();
      const now = new Date();
      vi.setSystemTime(now);

      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const dataDecoded = dataDecodedBuilder().build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', ComposableCowAddress)
        .with('data', data)
        .with('operation', Operation.CALL)
        .build();
      const contract = contractBuilder()
        .with('address', ComposableCowAddress)
        .build();
      const contractPage = pageBuilder().with('results', [contract]).build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${buyToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${sellToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/app_data/${appDataHash}`) {
          return Promise.resolve({ data: rawify(fullAppData), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (url === `${dataDecoderUrl}/api/v1/contracts/${contract.address}`) {
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect({
          txInfo: {
            type: 'TwapOrder',
            humanDescription: null,
            status: 'presignaturePending',
            kind: 'sell',
            class: 'limit',
            activeOrderUid: null,
            validUntil: Math.ceil(now.getTime() / 1_000) + 3599,
            sellAmount: '427173750967724283500',
            buyAmount: '1222579021996502268',
            executedSellAmount: '0',
            executedBuyAmount: '0',
            executedFee: '0',
            executedFeeToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            sellToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            buyToken: {
              address: buyToken.address,
              decimals: buyToken.decimals,
              logoUri: buyToken.logoUri,
              name: buyToken.name,
              symbol: buyToken.symbol,
              trusted: buyToken.trusted,
            },
            receiver: '0x31eaC7F0141837B266De30f4dc9aF15629Bd5381',
            owner: '0x31eaC7F0141837B266De30f4dc9aF15629Bd5381',
            fullAppData: appData,
            numberOfParts: '2',
            partSellAmount: '213586875483862141750',
            minPartLimit: '611289510998251134',
            timeBetweenParts: 1800,
            durationOfPart: { durationType: 'AUTO' },
            startTime: { startType: 'AT_MINING_TIME' },
          },
          txData: {
            hexData: previewTransactionDto.data,
            dataDecoded,
            to: {
              value: ComposableCowAddress,
              name: contract.displayName,
              logoUri: contract.logoUrl,
            },
            value: previewTransactionDto.value,
            operation: previewTransactionDto.operation,
            trustedDelegateCallTarget: null,
            addressInfoIndex: null,
            tokenInfoIndex: null,
          },
        });
      vi.useRealTimers();
    });

    it('should preview a batched transaction', async () => {
      vi.useFakeTimers();
      const now = new Date();
      vi.setSystemTime(now);

      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const twapTransaction = {
        operation: Operation.CALL,
        data,
        to: ComposableCowAddress,
        value: BigInt(0),
      } as const;
      const multiSendTransaction = multiSendEncoder().with(
        'transactions',
        multiSendTransactionsEncoder([twapTransaction]),
      );
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('data', multiSendTransaction.encode())
        .with('operation', Operation.CALL)
        .build();
      const dataDecoded = dataDecodedBuilder().build();
      const contract = contractBuilder()
        .with('address', previewTransactionDto.to)
        .build();
      const contractPage = pageBuilder().with('results', [contract]).build();
      const tokenResponse = tokenBuilder()
        .with('address', ComposableCowAddress)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${buyToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${sellToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/app_data/${appDataHash}`) {
          return Promise.resolve({ data: rawify(fullAppData), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (url === `${dataDecoderUrl}/api/v1/contracts/${contract.address}`) {
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${twapTransaction.to}/`
        ) {
          return Promise.resolve({ data: rawify(tokenResponse), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect({
          txInfo: {
            type: 'TwapOrder',
            humanDescription: null,
            status: 'presignaturePending',
            kind: 'sell',
            class: 'limit',
            activeOrderUid: null,
            validUntil: Math.ceil(now.getTime() / 1_000) + 3599,
            sellAmount: '427173750967724283500',
            buyAmount: '1222579021996502268',
            executedSellAmount: '0',
            executedBuyAmount: '0',
            executedFee: '0',
            executedFeeToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            sellToken: {
              address: sellToken.address,
              decimals: sellToken.decimals,
              logoUri: sellToken.logoUri,
              name: sellToken.name,
              symbol: sellToken.symbol,
              trusted: sellToken.trusted,
            },
            buyToken: {
              address: buyToken.address,
              decimals: buyToken.decimals,
              logoUri: buyToken.logoUri,
              name: buyToken.name,
              symbol: buyToken.symbol,
              trusted: buyToken.trusted,
            },
            receiver: '0x31eaC7F0141837B266De30f4dc9aF15629Bd5381',
            owner: '0x31eaC7F0141837B266De30f4dc9aF15629Bd5381',
            fullAppData: appData,
            numberOfParts: '2',
            partSellAmount: '213586875483862141750',
            minPartLimit: '611289510998251134',
            timeBetweenParts: 1800,
            durationOfPart: { durationType: 'AUTO' },
            startTime: { startType: 'AT_MINING_TIME' },
          },
          txData: {
            hexData: previewTransactionDto.data,
            dataDecoded,
            to: {
              value: previewTransactionDto.to,
              name: contract.displayName,
              logoUri: contract.logoUrl,
            },
            value: previewTransactionDto.value,
            operation: previewTransactionDto.operation,
            trustedDelegateCallTarget: null,
            addressInfoIndex: null,
            tokenInfoIndex: null,
          },
        });
      vi.useRealTimers();
    });

    it('should return a "standard" transaction preview if buy token is not available', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const dataDecoded = dataDecodedBuilder().build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', ComposableCowAddress)
        .with('data', data)
        .with('operation', Operation.CALL)
        .build();
      const contract = contractBuilder()
        .with('address', ComposableCowAddress)
        .build();
      const contractPage = pageBuilder().with('results', [contract]).build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${buyToken.address}/`
        ) {
          return Promise.reject({ status: 500 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${sellToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/app_data/${appDataHash}`) {
          return Promise.resolve({ data: rawify(fullAppData), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (url === `${dataDecoderUrl}/api/v1/contracts/${contract.address}`) {
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });

    it('should return a "standard" transaction preview if sell token is not available', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const dataDecoded = dataDecodedBuilder().build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', ComposableCowAddress)
        .with('data', data)
        .with('operation', Operation.CALL)
        .build();
      const contract = contractBuilder()
        .with('address', ComposableCowAddress)
        .build();
      const contractPage = pageBuilder().with('results', [contract]).build();
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${buyToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${sellToken.address}/`
        ) {
          return Promise.reject({ status: 500 });
        }
        if (url === `${swapsApiUrl}/api/v1/app_data/${appDataHash}`) {
          return Promise.resolve({ data: rawify(fullAppData), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (url === `${dataDecoderUrl}/api/v1/contracts/${contract.address}`) {
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });

    it('should return a "standard" transaction preview if the swap app is restricted', async () => {
      const chain = chainBuilder().with('chainId', swapsChainId).build();
      const dataDecoded = dataDecodedBuilder().build();
      const previewTransactionDto = previewTransactionDtoBuilder()
        .with('to', ComposableCowAddress)
        .with('data', data)
        .with('operation', Operation.CALL)
        .build();
      const contract = contractBuilder()
        .with('address', ComposableCowAddress)
        .build();
      const contractPage = pageBuilder().with('results', [contract]).build();
      const fullAppData = {
        fullAppData: JSON.stringify({
          appCode:
            // We don't use buzzNoun here as it can generate the same value as swapsVerifiedApp
            'restricted app code',
        }),
      };
      networkService.get.mockImplementation(({ url }) => {
        if (url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}`) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${buyToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(buyToken), status: 200 });
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${sellToken.address}/`
        ) {
          return Promise.resolve({ data: rawify(sellToken), status: 200 });
        }
        if (url === `${swapsApiUrl}/api/v1/app_data/${appDataHash}`) {
          return Promise.resolve({ data: rawify(fullAppData), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (url === `${dataDecoderUrl}/api/v1/contracts/${contract.address}`) {
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });
      networkService.post.mockImplementation(({ url }) => {
        if (url === `${dataDecoderUrl}/api/v1/data-decoder`) {
          return Promise.resolve({
            data: rawify(dataDecoded),
            status: 200,
          });
        }
        return Promise.reject(new Error(`Could not match ${url}`));
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/preview`,
        )
        .send(previewTransactionDto)
        .expect(200)
        .expect(({ body }) => expect(body.txInfo.type).toBe('Custom'));
    });
  });
});
