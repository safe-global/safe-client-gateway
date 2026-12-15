// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { ConfigurationModule } from '#/config/configuration.module';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { TestCacheModule } from '#/datasources/cache/__tests__/test.cache.module';
import { TestNetworkModule } from '#/datasources/network/__tests__/test.network.module';
import { TestSafeInternalNetworkModule } from '#/datasources/network/__tests__/test.safe-internal.network.module';
import { TestTxAuthNetworkModule } from '#/datasources/network/__tests__/test.tx-auth.network.module';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { SafeInternalNetworkModule } from '#/datasources/network/safe-internal.network.module';
import { TxAuthNetworkModule } from '#/datasources/network/tx-auth.network.module';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { getMalformedSignature } from '#/domain/common/utils/__tests__/signatures.builder';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { TestLoggingModule } from '#/logging/__tests__/test.logging.module';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { contractBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/contract.builder';
import { dataDecodedBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/data-decoded.builder';
import {
  toJson as multisigToJson,
  multisigTransactionBuilder,
} from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { safeAppBuilder } from '#/modules/safe-apps/domain/entities/__tests__/safe-app.builder';
import { TestSafeQueueModule } from '#/modules/safe-queue/__tests__/test.safe-queue.module';
import { safeQueueMultisigTransactionFrom } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import { SafeQueueModule } from '#/modules/safe-queue/safe-queue.module';
import { TestSpaceSafesRepositoryModule } from '#/modules/spaces/domain/safes/__tests__/test.space-safes-repository.module';
import { SpaceSafesRepositoryModule } from '#/modules/spaces/domain/safes/space-safes-repository.module';
import { tokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import { addConfirmationDtoBuilder } from '#/modules/transactions/routes/__tests__/entities/add-confirmation.dto.builder';
import { TransactionsModule } from '#/modules/transactions/transactions.module';
import { GlobalErrorFilter } from '#/routes/common/filters/global-error.filter';
import { ZodErrorFilter } from '#/routes/common/filters/zod-error.filter';
import { rawify } from '#/validation/entities/raw.entity';

describe('Add transaction confirmations - Transactions Controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let safeDecoderUrl: string;
  let queueBaseUri: string;
  let networkService: MockedObject<INetworkService>;
  let loggingService: MockedObject<ILoggingService>;

  async function initApp(config: typeof configuration): Promise<void> {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        // feature
        TransactionsModule,
        // common
        TestCacheModule,
        ConfigurationModule.register(config),
        TestLoggingModule,
        TestNetworkModule,
      ],
      providers: [
        // TODO: Add to all tests to reflect app implementation
        {
          provide: APP_FILTER,
          useClass: GlobalErrorFilter,
        },
        { provide: APP_FILTER, useClass: ZodErrorFilter },
      ],
    })
      .overrideModule(TxAuthNetworkModule)
      .useModule(TestTxAuthNetworkModule)
      .overrideModule(SafeInternalNetworkModule)
      .useModule(TestSafeInternalNetworkModule)
      .overrideModule(SafeQueueModule)
      .useModule(TestSafeQueueModule)
      .overrideModule(SpaceSafesRepositoryModule)
      .useModule(TestSpaceSafesRepositoryModule)
      .compile();

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    safeDecoderUrl = configurationService.getOrThrow('safeDataDecoder.baseUri');
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');
    networkService = moduleFixture.get(NetworkService);
    loggingService = moduleFixture.get(LoggingService);

    // TODO: Override module to avoid spying
    vi.spyOn(loggingService, 'error');

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  }

  beforeEach(async () => {
    vi.resetAllMocks();

    const baseConfiguration = configuration();
    const testConfiguration = (): typeof baseConfiguration => ({
      ...baseConfiguration,
      features: {
        ...baseConfiguration.features,
        ethSign: true,
      },
    });

    await initApp(testConfiguration);
  });

  afterEach(async () => {
    await app?.close();
  });

  it('should throw a validation error', async () => {
    await request(app.getHttpServer())
      .post(
        `/v1/chains/${faker.string.numeric()}/transactions/${faker.finance.ethereumAddress()}/confirmations`,
      )
      .send({ signature: 1 })
      .expect(422)
      .expect({
        statusCode: 422,
        code: 'invalid_type',
        expected: 'string',
        path: ['signature'],
        message: 'Invalid input: expected string, received number',
      });
  });

  it.each(Object.values(SignatureType))(
    'should confirm a transaction with a %s signature and return the updated transaction',
    async (signatureType) => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const safeApps = [safeAppBuilder().build()];
      const contractPage = pageBuilder()
        .with('results', [contractBuilder().build()])
        .build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('isExecuted', false)
        .buildWithConfirmations({
          signers: [signer],
          chainId: chain.chainId,
          safe,
          signatureType,
        });
      const queueTransaction = safeQueueMultisigTransactionFrom(
        transaction,
        chain.chainId,
      ).build();
      const dataDecoder = dataDecodedBuilder().build();
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      const gasToken = tokenBuilder().build();
      const token = tokenBuilder().build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getQueueTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
        const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
        const getToContractUrl = `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`;
        const getToTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getQueueTransactionUrl:
            return Promise.resolve({
              data: rawify(queueTransaction),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getGasTokenContractUrl:
            return Promise.resolve({ data: rawify(gasToken), status: 200 });
          case getToContractUrl:
            return Promise.resolve({ data: rawify(contractPage), status: 200 });
          case getToTokenUrl:
            return Promise.resolve({ data: rawify(token), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        const postConfirmationUrl = `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}/signatures`;
        const getDataDecoderUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
        switch (url) {
          case postConfirmationUrl:
            return Promise.resolve({ data: rawify({}), status: 200 });
          case getDataDecoderUrl:
            return Promise.resolve({ data: rawify(dataDecoder), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            safeAddress: safe.address,
            txId: `multisig_${transaction.safe}_${transaction.safeTxHash}`,
            executedAt: null,
            txStatus: expect.any(String),
            txInfo: expect.any(Object),
            txData: expect.any(Object),
            txHash: null,
            detailedExecutionInfo: expect.any(Object),
            safeAppInfo: expect.any(Object),
          }),
        );
      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}/signatures`,
          data: { signatures: [addConfirmationDto.signature] },
        }),
      );
    },
  );

  it('should confirm a transaction that holds a confirmation of an owner removed while it was queued', async () => {
    const chain = chainBuilder().build();
    const [formerOwner, owner] = Array.from({ length: 2 }, () => {
      return privateKeyToAccount(generatePrivateKey());
    });
    const safe = safeBuilder()
      .with('owners', [formerOwner.address, owner.address])
      .build();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('nonce', safe.nonce)
      .with('isExecuted', false)
      .with('proposer', formerOwner.address)
      .buildWithConfirmations({
        signers: [formerOwner, owner],
        chainId: chain.chainId,
        safe,
      });
    const [formerOwnerConfirmation, ownerConfirmation] =
      transaction.confirmations as NonNullable<
        typeof transaction.confirmations
      >;
    const queueTransaction = safeQueueMultisigTransactionFrom(
      { ...transaction, confirmations: [formerOwnerConfirmation] },
      chain.chainId,
    ).build();
    safe.owners = [owner.address];
    const addConfirmationDto = addConfirmationDtoBuilder()
      .with('signature', ownerConfirmation.signature as Address)
      .build();
    const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
    const getQueueTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}`;
    const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
    const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
    const getContractUrlPattern = `${safeDecoderUrl}/api/v1/contracts/`;
    const getTokenUrlPattern = `${chain.transactionService}/api/v1/tokens/`;
    const postConfirmationUrl = `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}/signatures`;
    networkService.get.mockImplementation(({ url }) => {
      if (url === getChainUrl) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (url === getQueueTransactionUrl) {
        return Promise.resolve({ data: rawify(queueTransaction), status: 200 });
      }
      if (url === getSafeUrl) {
        return Promise.resolve({ data: rawify(safe), status: 200 });
      }
      if (url === getSafeAppsUrl) {
        return Promise.resolve({
          data: rawify([safeAppBuilder().build()]),
          status: 200,
        });
      }
      if (url.startsWith(getContractUrlPattern)) {
        return Promise.resolve({
          data: rawify(pageBuilder().with('results', []).build()),
          status: 200,
        });
      }
      if (url.startsWith(getTokenUrlPattern)) {
        return Promise.resolve({
          data: rawify(tokenBuilder().build()),
          status: 200,
        });
      }
      return Promise.reject(new Error(`Could not match ${url}`));
    });
    networkService.post.mockImplementation(({ url }) => {
      if (url === postConfirmationUrl) {
        return Promise.resolve({ data: rawify({}), status: 200 });
      }
      if (url === `${safeDecoderUrl}/api/v1/data-decoder`) {
        return Promise.resolve({
          data: rawify(dataDecodedBuilder().build()),
          status: 200,
        });
      }
      return Promise.reject(new Error(`Could not match ${url}`));
    });

    await request(app.getHttpServer())
      .post(
        `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
      )
      .send(addConfirmationDto)
      .expect(200);

    expect(networkService.post).toHaveBeenCalledWith(
      expect.objectContaining({
        url: postConfirmationUrl,
        data: { signatures: [addConfirmationDto.signature] },
      }),
    );
  });

  describe('Verification', () => {
    it('should throw for executed transactions', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('isExecuted', true)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          message: 'Invalid nonce',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw if the nonce is below that of the Safe', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce - 1)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          message: 'Invalid nonce',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw and log if the safeTxHash could not be calculated', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      safe.version = null;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(502)
        .expect({
          statusCode: 502,
          message: 'Could not calculate safeTxHash',
        });

      expect(loggingService.error).toHaveBeenCalledWith({
        message: 'Could not calculate safeTxHash',
        chainId: chain.chainId,
        safeAddress: safe.address,
        safeVersion: safe.version,
        safeTxHash: transaction.safeTxHash,
        transaction: {
          to: transaction.to,
          value: transaction.value,
          data: transaction.data,
          operation: transaction.operation,
          safeTxGas: transaction.safeTxGas,
          baseGas: transaction.baseGas,
          gasPrice: transaction.gasPrice,
          gasToken: transaction.gasToken,
          refundReceiver: transaction.refundReceiver,
          nonce: transaction.nonce,
        },
        source: 'API',
      });
    });

    it('should throw and log if the safeTxHash does not match', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      transaction.data = faker.string.hexadecimal({
        length: 64,
      }) as Address;

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(502)
        .expect({
          statusCode: 502,
          message: 'Invalid safeTxHash',
        });

      expect(loggingService.error).toHaveBeenCalledWith({
        event: 'safeTxHash does not match',
        chainId: chain.chainId,
        safeAddress: safe.address,
        safeVersion: safe.version,
        safeTxHash: transaction.safeTxHash,
        transaction: {
          to: transaction.to,
          value: transaction.value,
          data: transaction.data,
          operation: transaction.operation,
          safeTxGas: transaction.safeTxGas,
          baseGas: transaction.baseGas,
          gasPrice: transaction.gasPrice,
          gasToken: transaction.gasToken,
          refundReceiver: transaction.refundReceiver,
          nonce: transaction.nonce,
        },
        type: 'TRANSACTION_VALIDITY',
        source: 'API',
      });
    });

    it('should throw if a signature is not a valid hex bytes string', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce - 1)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      const confirmations = transaction.confirmations as NonNullable<
        typeof transaction.confirmations
      >;
      confirmations[0].signature = confirmations[0].signature?.slice(
        0,
        129,
      ) as Address;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', confirmations[0].signature)
        .build();

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: 'Invalid hex bytes',
          path: ['signature'],
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw if the signature length is invalid', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce - 1)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      const confirmations = transaction.confirmations as NonNullable<
        typeof transaction.confirmations
      >;
      confirmations[0].signature = confirmations[0].signature?.slice(
        0,
        128,
      ) as Address;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', confirmations[0].signature)
        .build();

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: 'Invalid signature',
          path: ['signature'],
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it.each(Object.values(SignatureType))(
      'should throw and log if a %s signature is invalid',
      async (signatureType) => {
        const chain = chainBuilder().build();
        const privateKey = generatePrivateKey();
        const signer = privateKeyToAccount(privateKey);
        const safe = safeBuilder().with('owners', [signer.address]).build();
        const transaction = multisigToJson(
          await multisigTransactionBuilder()
            .with('safe', safe.address)
            .with('nonce', safe.nonce)
            .with('isExecuted', false)
            .buildWithConfirmations({
              signers: [signer],
              chainId: chain.chainId,
              safe,
              signatureType,
            }),
        ) as MultisigTransaction;
        const v = transaction.confirmations?.[0].signature?.slice(-2);
        const addConfirmationDto = addConfirmationDtoBuilder()
          .with('signature', `0x${'-'.repeat(128)}${v}`)
          .build();

        await request(app.getHttpServer())
          .post(
            `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
          )
          .send(addConfirmationDto)
          .expect(422)
          .expect({
            statusCode: 422,
            code: 'custom',
            message: 'Invalid "0x" notated hex string',
            path: ['signature'],
          });

        expect(loggingService.error).not.toHaveBeenCalled();
      },
    );

    it('should return 422 for a malformed signature', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('isExecuted', false)
        .buildWithConfirmations({
          signers: [signer],
          chainId: chain.chainId,
          safe,
        });
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with(
          'signature',
          getMalformedSignature('Insufficient length for dynamic part'),
        )
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(multisigToJson(transaction)),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          message: 'Invalid signature',
          statusCode: 422,
        });

      expect(networkService.post).not.toHaveBeenCalled();
      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw if eth_sign is disabled', async () => {
      const defaultConfiguration = configuration();
      const testConfiguration = (): ReturnType<typeof configuration> => ({
        ...defaultConfiguration,
        features: {
          ...defaultConfiguration.features,
          ethSign: false,
        },
      });
      await initApp(testConfiguration);
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
            signatureType: SignatureType.EthSign,
          }),
      ) as MultisigTransaction;
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(422)
        .expect({
          message: 'eth_sign is disabled',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw and log if the signer is not an owner', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = multisigToJson(
        await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('isExecuted', false)
          .buildWithConfirmations({
            signers: [signer],
            chainId: chain.chainId,
            safe,
          }),
      ) as MultisigTransaction;
      safe.owners = [getAddress(faker.finance.ethereumAddress())];
      const addConfirmationDto = addConfirmationDtoBuilder()
        .with('signature', transaction.confirmations?.[0].signature as Address)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${chain.transactionService}/api/v2/multisig-transactions/${transaction.safeTxHash}/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${transaction.safe}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({ data: rawify(transaction), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${transaction.safeTxHash}/confirmations`,
        )
        .send(addConfirmationDto)
        .expect(502)
        .expect({
          message: 'Invalid signature',
          statusCode: 502,
        });

      expect(loggingService.error).toHaveBeenCalledWith({
        event: 'Recovered address does not match signer',
        chainId: chain.chainId,
        safeAddress: safe.address,
        safeVersion: safe.version,
        safeTxHash: transaction.safeTxHash,
        signerAddress: transaction.confirmations?.[0].owner,
        signature: transaction.confirmations?.[0].signature,
        type: 'TRANSACTION_VALIDITY',
        source: 'API',
      });
    });
  });
});
