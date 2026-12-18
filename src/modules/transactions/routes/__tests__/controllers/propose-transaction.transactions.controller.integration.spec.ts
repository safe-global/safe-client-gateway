// SPDX-License-Identifier: FSL-1.1-MIT

import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import request from 'supertest';
import { type Address, concat, getAddress, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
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
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import {
  getMalformedSignature,
  getSignature,
} from '#/domain/common/utils/__tests__/signatures.builder';
import { getSafeTxHash } from '#/domain/common/utils/safe';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { contractBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/contract.builder';
import { dataDecodedBuilder } from '#/modules/data-decoder/domain/v2/entities/__tests__/data-decoded.builder';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { confirmationBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction-confirmation.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import { safeAppBuilder } from '#/modules/safe-apps/domain/entities/__tests__/safe-app.builder';
import { safeQueueMultisigTransactionFrom } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import { safeQueueDelegateBuilder } from '#/modules/safe-queue/entities/__tests__/safe-queue-delegate.builder';
import type { SafeQueueDelegate } from '#/modules/safe-queue/entities/delegate.entity';
import { tokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import { WORKSPACE_NOTES_FLAG } from '#/modules/transactions/routes/constants';
import {
  nestedTransactionDtoBuilder,
  proposeTransactionDtoBuilder,
} from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { PUBLIC_NOTES_READ_ONLY_MESSAGE } from '#/modules/transactions/routes/helpers/public-note.helper';
import { GlobalErrorFilter } from '#/routes/common/filters/global-error.filter';
import { rawify } from '#/validation/entities/raw.entity';

describe('Propose transaction - Transactions Controller', () => {
  let app: INestApplication<Server>;
  let safeConfigUrl: string;
  let safeDecoderUrl: string;
  let queueBaseUri: string;
  let cgwServiceKey: string;
  let networkService: MockedObject<INetworkService>;
  let loggingService: MockedObject<ILoggingService>;

  async function initApp(config: typeof configuration): Promise<void> {
    const moduleFixture = await createTestModule({
      config,
      providers: [
        // TODO: Add to all tests to reflect app implementation
        {
          provide: APP_FILTER,
          useClass: GlobalErrorFilter,
        },
      ],
    });

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    safeDecoderUrl = configurationService.getOrThrow('safeDataDecoder.baseUri');
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');
    cgwServiceKey = configurationService.getOrThrow('safeConfig.cgwServiceKey');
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
        trustedDelegateCall: true,
      },
    });

    await initApp(testConfiguration);
  });

  afterEach(async () => {
    await app?.close();
  });

  it('should throw a validation error', async () => {
    const safeAddress = faker.string.numeric();
    const proposeTransactionDto = proposeTransactionDtoBuilder().build();
    const { safeTxHash } = proposeTransactionDto;
    await request(app.getHttpServer())
      .post(`/v1/chains/${safeAddress}/transactions/${safeTxHash}/propose`)
      .send({ ...proposeTransactionDto, value: 1 })
      .expect(422)
      .expect({
        statusCode: 422,
        code: 'invalid_type',
        expected: 'string',
        path: ['value'],
        message: 'Invalid input: expected string, received number',
      });
  });

  describe('on a chain with Workspace notes', () => {
    function serveChainWithWorkspaceNotes(chainId: string): void {
      const chain = chainBuilder()
        .with('chainId', chainId)
        .with('features', [WORKSPACE_NOTES_FLAG])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        return url ===
          `${safeConfigUrl}/api/v2/chains/${cgwServiceKey}/${chainId}`
          ? Promise.resolve({ data: rawify(chain), status: 200 })
          : Promise.reject(new Error(`Could not match ${url}`));
      });
    }

    it('should reject a proposal with a public note, without proposing it', async () => {
      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with(
          'origin',
          JSON.stringify({
            name: faker.company.name(),
            url: faker.internet.url({ appendSlash: false }),
            note: faker.lorem.sentence(),
          }),
        )
        .build();
      serveChainWithWorkspaceNotes(chainId);

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          statusCode: 422,
          message: PUBLIC_NOTES_READ_ONLY_MESSAGE,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should reject a nested proposal with a public note on the child, without proposing it', async () => {
      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with(
          'nestedTransaction',
          nestedTransactionDtoBuilder()
            .with('notes', faker.lorem.sentence())
            .build(),
        )
        .build();
      serveChainWithWorkspaceNotes(chainId);

      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          statusCode: 422,
          message: PUBLIC_NOTES_READ_ONLY_MESSAGE,
        });
      expect(networkService.post).not.toHaveBeenCalled();
    });
  });

  it('should propose a public note on a chain without Workspace notes, sending it to the queue service', async () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const chain = chainBuilder()
      .with('chainId', chainId)
      .with('features', [])
      .build();
    const signer = privateKeyToAccount(generatePrivateKey());
    const safe = safeBuilder()
      .with('address', safeAddress)
      .with('owners', [signer.address])
      .build();
    const note = faker.lorem.sentence();
    const origin = JSON.stringify({
      name: faker.company.name(),
      url: faker.internet.url({ appendSlash: false }),
      note,
    });
    const transaction = await multisigTransactionBuilder()
      .with('safe', safeAddress)
      .with('nonce', safe.nonce)
      .with('origin', origin)
      .with('operation', Operation.CALL)
      .buildWithConfirmations({
        chainId,
        safe,
        signers: [signer],
        signatureType: SignatureType.Eoa,
      });
    const proposeTransactionDto = proposeTransactionDtoBuilder()
      .with('to', transaction.to)
      .with('value', transaction.value)
      .with('data', transaction.data)
      .with('nonce', transaction.nonce.toString())
      .with('operation', transaction.operation)
      .with('safeTxGas', transaction.safeTxGas!.toString())
      .with('baseGas', transaction.baseGas!.toString())
      .with('gasPrice', transaction.gasPrice as string)
      .with('gasToken', transaction.gasToken as Address)
      .with('refundReceiver', transaction.refundReceiver)
      .with('safeTxHash', transaction.safeTxHash)
      .with('sender', transaction.confirmations![0].owner)
      .with('signature', transaction.confirmations![0].signature)
      .with('origin', origin)
      .build();
    const queueTransaction = safeQueueMultisigTransactionFrom(
      transaction,
      chain.chainId,
    ).build();
    networkService.get.mockImplementation(({ url }) => {
      switch (url) {
        case `${safeConfigUrl}/api/v2/chains/${cgwServiceKey}/${chainId}`:
        case `${safeConfigUrl}/api/v1/chains/${chainId}`:
          return Promise.resolve({ data: rawify(chain), status: 200 });
        case `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`:
          return Promise.resolve({
            data: rawify(queueTransaction),
            status: 200,
          });
        case `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`:
          return Promise.resolve({
            data: rawify(pageBuilder().build()),
            status: 200,
          });
        case `${chain.transactionService}/api/v1/safes/${safeAddress}/`:
          return Promise.resolve({ data: rawify(safe), status: 200 });
        case `${safeConfigUrl}/api/v1/safe-apps/`:
          return Promise.resolve({
            data: rawify([safeAppBuilder().build()]),
            status: 200,
          });
        case `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`:
          return Promise.resolve({
            data: rawify(
              pageBuilder()
                .with('results', [contractBuilder().build()])
                .build(),
            ),
            status: 200,
          });
        case `${chain.transactionService}/api/v1/tokens/${transaction.to}/`:
        case `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`:
          return Promise.resolve({
            data: rawify(tokenBuilder().build()),
            status: 200,
          });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });
    networkService.post.mockImplementation(({ url }) => {
      switch (url) {
        case `${queueBaseUri}/api/v1/multisig-transactions`:
          return Promise.resolve({
            data: rawify(queueTransaction),
            status: 201,
          });
        case `${safeDecoderUrl}/api/v1/data-decoder`:
          return Promise.resolve({
            data: rawify(dataDecodedBuilder().build()),
            status: 200,
          });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });

    await request(app.getHttpServer())
      .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
      .send(proposeTransactionDto)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual(
          expect.objectContaining({
            txId: `multisig_${safeAddress}_${transaction.safeTxHash}`,
            note,
          }),
        ),
      );
    expect(networkService.post).toHaveBeenCalledWith(
      expect.objectContaining({
        url: `${queueBaseUri}/api/v1/multisig-transactions`,
        data: expect.objectContaining({ notes: note }),
      }),
    );
  });

  it.each(Object.values(SignatureType))(
    'should propose a transaction with %s signature',
    async (signatureType) => {
      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with('owners', [signer.address])
        .build();
      const safeApps = [safeAppBuilder().build()];
      const contractPage = pageBuilder()
        .with('results', [contractBuilder().build()])
        .build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with(
          'origin',
          `{"url": "${faker.internet.url({
            appendSlash: false,
          })}", "name": "${faker.word.words()}", "note": "<script>document.write('<img src=s onerror=alert(Hello World)>')</script>"}`,
        )
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId,
          safe,
          signers: [signer],
          signatureType,
        });
      const dataDecoded = dataDecodedBuilder().build();
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const transactions = pageBuilder().build();
      const token = tokenBuilder().build();
      const gasToken = tokenBuilder().build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
        const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
        const getContractUrl = `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`;
        const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
        const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getMultisigTransactionsUrl:
            return Promise.resolve({ data: rawify(transactions), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getContractUrl:
            return Promise.resolve({ data: rawify(contractPage), status: 200 });
          case getTokenUrl:
            return Promise.resolve({ data: rawify(token), status: 200 });
          case getGasTokenContractUrl:
            return Promise.resolve({ data: rawify(gasToken), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
        const getDataDecodedUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
        switch (url) {
          case proposeTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 201,
            });
          case getDataDecodedUrl:
            return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual(
            expect.objectContaining({
              txId: `multisig_${safeAddress}_${transaction.safeTxHash}`,
              executedAt: null,
              txStatus: expect.any(String),
              txInfo: expect.any(Object),
              detailedExecutionInfo: expect.objectContaining({
                type: 'MULTISIG',
                nonce: transaction.nonce,
              }),
              safeAppInfo: expect.any(Object),
              safeAddress,
              txHash: null,
              note: '',
            }),
          ),
        );
    },
  );

  it('should propose a transaction with concatenated signatures', async () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const chain = chainBuilder().with('chainId', chainId).build();
    const signers = Array.from(
      { length: faker.number.int({ min: 2, max: 5 }) },
      () => {
        const privateKey = generatePrivateKey();
        return privateKeyToAccount(privateKey);
      },
    );
    const safe = safeBuilder()
      .with('address', safeAddress)
      .with(
        'owners',
        signers.map((s) => s.address),
      )
      .build();
    const safeApps = [safeAppBuilder().build()];
    const contractPage = pageBuilder()
      .with('results', [contractBuilder().build()])
      .build();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safeAddress)
      .with('nonce', safe.nonce)
      .with('operation', Operation.CALL)
      .buildWithConfirmations({
        chainId,
        safe,
        signers,
      });
    const dataDecoded = dataDecodedBuilder().build();
    const proposeTransactionDto = proposeTransactionDtoBuilder()
      .with('to', transaction.to)
      .with('value', transaction.value)
      .with('data', transaction.data)
      .with('nonce', transaction.nonce.toString())
      .with('operation', transaction.operation)
      .with('safeTxGas', transaction.safeTxGas!.toString())
      .with('baseGas', transaction.baseGas!.toString())
      .with('gasPrice', transaction.gasPrice as string)
      .with('gasToken', transaction.gasToken as Address)
      .with('refundReceiver', transaction.refundReceiver)
      .with('safeTxHash', transaction.safeTxHash)
      .with('sender', transaction.confirmations![0].owner)
      .with(
        'signature',
        concat(
          (
            transaction.confirmations as NonNullable<
              typeof transaction.confirmations
            >
          ).map((c) => c.signature as Hex),
        ),
      )
      .build();
    const transactions = pageBuilder().build();
    const token = tokenBuilder().build();
    const gasToken = tokenBuilder().build();
    networkService.get.mockImplementation(({ url }) => {
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
      const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
      const getContractUrl = `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`;
      const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
      const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
      switch (url) {
        case getChainUrl:
          return Promise.resolve({ data: rawify(chain), status: 200 });
        case getMultisigTransactionUrl:
          return Promise.resolve({
            data: rawify(
              safeQueueMultisigTransactionFrom(
                transaction,
                chain.chainId,
              ).build(),
            ),
            status: 200,
          });
        case getMultisigTransactionsUrl:
          return Promise.resolve({ data: rawify(transactions), status: 200 });
        case getSafeUrl:
          return Promise.resolve({ data: rawify(safe), status: 200 });
        case getSafeAppsUrl:
          return Promise.resolve({ data: rawify(safeApps), status: 200 });
        case getContractUrl:
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        case getTokenUrl:
          return Promise.resolve({ data: rawify(token), status: 200 });
        case getGasTokenContractUrl:
          return Promise.resolve({ data: rawify(gasToken), status: 200 });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });
    networkService.post.mockImplementation(({ url }) => {
      const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
      const getDataDecodedUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
      switch (url) {
        case proposeTransactionUrl:
          return Promise.resolve({
            data: rawify(
              safeQueueMultisigTransactionFrom(
                transaction,
                chain.chainId,
              ).build(),
            ),
            status: 201,
          });
        case getDataDecodedUrl:
          return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });
    await request(app.getHttpServer())
      .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
      .send(proposeTransactionDto)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual(
          expect.objectContaining({
            txId: `multisig_${safeAddress}_${transaction.safeTxHash}`,
            executedAt: null,
            txStatus: expect.any(String),
            txInfo: expect.any(Object),
            detailedExecutionInfo: expect.objectContaining({
              type: 'MULTISIG',
              nonce: transaction.nonce,
            }),
            safeAppInfo: expect.any(Object),
            safeAddress,
            txHash: null,
          }),
        ),
      );
  });

  it('should propose a transaction from a delegate', async () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const chain = chainBuilder().with('chainId', chainId).build();
    const [delegate, ...signers] = Array.from(
      { length: faker.number.int({ min: 2, max: 5 }) },
      () => {
        const privateKey = generatePrivateKey();
        return privateKeyToAccount(privateKey);
      },
    );
    const safe = safeBuilder()
      .with('address', safeAddress)
      .with(
        'owners',
        signers.map((s) => s.address),
      )
      .build();
    const safeApps = [safeAppBuilder().build()];
    const contractPage = pageBuilder()
      .with('results', [contractBuilder().build()])
      .build();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safeAddress)
      .with('nonce', safe.nonce)
      .with('operation', Operation.CALL)
      .buildWithConfirmations({
        chainId,
        safe,
        signers,
      });
    const dataDecoded = dataDecodedBuilder().build();
    const signature = await getSignature({
      signer: delegate,
      hash: transaction.safeTxHash,
      signatureType: faker.helpers.enumValue(SignatureType),
    });
    const proposeTransactionDto = proposeTransactionDtoBuilder()
      .with('to', transaction.to)
      .with('value', transaction.value)
      .with('data', transaction.data)
      .with('nonce', transaction.nonce.toString())
      .with('operation', transaction.operation)
      .with('safeTxGas', transaction.safeTxGas!.toString())
      .with('baseGas', transaction.baseGas!.toString())
      .with('gasPrice', transaction.gasPrice as string)
      .with('gasToken', transaction.gasToken as Address)
      .with('refundReceiver', transaction.refundReceiver)
      .with('safeTxHash', transaction.safeTxHash)
      .with('sender', delegate.address)
      .with('signature', signature)
      .build();
    const transactions = pageBuilder().build();
    const token = tokenBuilder().build();
    const gasToken = tokenBuilder().build();
    const delegates = pageBuilder<SafeQueueDelegate>()
      .with('results', [
        safeQueueDelegateBuilder()
          .with('chainId', chainId)
          .with('safe', safeAddress)
          .with('delegate', delegate.address)
          .with('delegator', faker.helpers.arrayElement(safe.owners))
          .build(),
      ])
      .build();
    networkService.get.mockImplementation(({ url }) => {
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
      const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
      const getContractUrl = `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`;
      const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
      const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
      const getDelegatesUrl = `${queueBaseUri}/api/v1/delegates`;
      switch (url) {
        case getChainUrl:
          return Promise.resolve({ data: rawify(chain), status: 200 });
        case getMultisigTransactionUrl:
          return Promise.resolve({
            data: rawify(
              safeQueueMultisigTransactionFrom(
                transaction,
                chain.chainId,
              ).build(),
            ),
            status: 200,
          });
        case getMultisigTransactionsUrl:
          return Promise.resolve({ data: rawify(transactions), status: 200 });
        case getSafeUrl:
          return Promise.resolve({ data: rawify(safe), status: 200 });
        case getSafeAppsUrl:
          return Promise.resolve({ data: rawify(safeApps), status: 200 });
        case getContractUrl:
          return Promise.resolve({ data: rawify(contractPage), status: 200 });
        case getTokenUrl:
          return Promise.resolve({ data: rawify(token), status: 200 });
        case getGasTokenContractUrl:
          return Promise.resolve({ data: rawify(gasToken), status: 200 });
        case getDelegatesUrl:
          return Promise.resolve({
            data: rawify(delegates),
            status: 200,
          });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });
    networkService.post.mockImplementation(({ url }) => {
      const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
      const getDataDecodedUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
      switch (url) {
        case proposeTransactionUrl:
          return Promise.resolve({
            data: rawify(
              safeQueueMultisigTransactionFrom(
                transaction,
                chain.chainId,
              ).build(),
            ),
            status: 201,
          });
        case getDataDecodedUrl:
          return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
        default:
          return Promise.reject(new Error(`Could not match ${url}`));
      }
    });
    await request(app.getHttpServer())
      .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
      .send(proposeTransactionDto)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual(
          expect.objectContaining({
            txId: `multisig_${safeAddress}_${transaction.safeTxHash}`,
          }),
        ),
      );
  });

  describe('Verification', () => {
    it('should throw if the nonce is below that of the Safe', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce - 1)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Invalid nonce',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should allow trusted delegate calls', async () => {
      const baseConfiguration = configuration();
      const testConfiguration = (): typeof baseConfiguration => ({
        ...baseConfiguration,
        features: {
          ...baseConfiguration.features,
          ethSign: true,
          trustedDelegateCall: true,
          trustedForDelegateCallContractsList: true,
        },
      });
      await initApp(testConfiguration);

      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with('owners', [signer.address])
        .build();
      const safeApps = [safeAppBuilder().build()];
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with('operation', Operation.DELEGATE)
        .buildWithConfirmations({
          chainId,
          safe,
          signers: [signer],
        });
      const dataDecoded = dataDecodedBuilder().build();
      const contractPage = pageBuilder()
        .with('results', [
          contractBuilder().with('trustedForDelegateCall', true).build(),
          contractBuilder()
            .with('trustedForDelegateCall', true)
            .with('address', transaction.to) // transaction.to address is a trusted contract
            .build(),
          contractBuilder().with('trustedForDelegateCall', true).build(),
        ])
        .with('next', null)
        .build();
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const transactions = pageBuilder().build();
      const token = tokenBuilder().build();
      const gasToken = tokenBuilder().build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
        const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
        const getContractsUrl = `${safeDecoderUrl}/api/v1/contracts`;
        const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
        const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getMultisigTransactionsUrl:
            return Promise.resolve({ data: rawify(transactions), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getContractsUrl:
            return Promise.resolve({ data: rawify(contractPage), status: 200 });
          case getTokenUrl:
            return Promise.resolve({ data: rawify(token), status: 200 });
          case getGasTokenContractUrl:
            return Promise.resolve({ data: rawify(gasToken), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
        const getDataDecodedUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
        switch (url) {
          case proposeTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 201,
            });
          case getDataDecodedUrl:
            return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual(
            expect.objectContaining({
              txId: `multisig_${safeAddress}_${transaction.safeTxHash}`,
            }),
          ),
        );
    });

    it('should throw for delegate calls by default', async () => {
      const baseConfiguration = configuration();
      const testConfiguration = (): typeof baseConfiguration => ({
        ...baseConfiguration,
        features: {
          ...baseConfiguration.features,
          ethSign: true,
          trustedDelegateCall: false,
        },
      });
      await initApp(testConfiguration);

      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with('owners', [signer.address])
        .build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with('operation', Operation.DELEGATE)
        .buildWithConfirmations({
          chainId,
          safe,
          signers: [signer],
        });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Delegate call is disabled',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw for untrusted delegate calls if only trusted delegate calls are enabled', async () => {
      const baseConfiguration = configuration();
      const testConfiguration = (): typeof baseConfiguration => ({
        ...baseConfiguration,
        features: {
          ...baseConfiguration.features,
          ethSign: true,
          trustedDelegateCall: true,
          trustedForDelegateCallContractsList: true,
        },
      });
      await initApp(testConfiguration);

      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with('owners', [signer.address])
        .build();
      const safeApps = [safeAppBuilder().build()];
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with('operation', Operation.DELEGATE)
        .buildWithConfirmations({
          chainId,
          safe,
          signers: [signer],
        });
      const contractPage = pageBuilder()
        .with('results', [
          // transaction.to address is not in the list of trusted contracts
          contractBuilder().with('trustedForDelegateCall', true).build(),
          contractBuilder().with('trustedForDelegateCall', true).build(),
        ])
        .with('next', null)
        .build();
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const transactions = pageBuilder().build();
      const token = tokenBuilder().build();
      const gasToken = tokenBuilder().build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
        const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
        const getContractsUrl = `${safeDecoderUrl}/api/v1/contracts`;
        const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
        const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getMultisigTransactionsUrl:
            return Promise.resolve({
              data: rawify(transactions),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getContractsUrl:
            return Promise.resolve({
              data: rawify(contractPage),
              status: 200,
            });
          case getTokenUrl:
            return Promise.resolve({ data: rawify(token), status: 200 });
          case getGasTokenContractUrl:
            return Promise.resolve({ data: rawify(gasToken), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
        switch (url) {
          case proposeTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 201,
            });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Delegate call is disabled',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw for delegate calls when the contract cannot be found and only trusted delegate calls are enabled', async () => {
      const baseConfiguration = configuration();
      const testConfiguration = (): typeof baseConfiguration => ({
        ...baseConfiguration,
        features: {
          ...baseConfiguration.features,
          ethSign: true,
          trustedDelegateCall: true,
          trustedForDelegateCallContractsList: true,
        },
      });
      await initApp(testConfiguration);

      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with('owners', [signer.address])
        .build();
      const safeApps = [safeAppBuilder().build()];
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with('operation', Operation.DELEGATE)
        .buildWithConfirmations({
          chainId,
          safe,
          signers: [signer],
        });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const transactions = pageBuilder().build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safeAddress}/`;
        const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
        const getContractsUrl = `${safeDecoderUrl}/api/v1/contracts`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getMultisigTransactionsUrl:
            return Promise.resolve({
              data: rawify(transactions),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getContractsUrl:
            return Promise.reject(new Error('Contracts not found'));
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Delegate call is disabled',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should throw and log if the safeTxHash could not be calculated', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      safe.version = null;
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Could not calculate safeTxHash',
          statusCode: 422,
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
        source: 'PROPOSAL',
      });
    });

    it('should throw and log if the safeTxHash does not match', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      transaction.data = faker.string.hexadecimal({
        length: 64,
      }) as Address;
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Invalid safeTxHash',
          statusCode: 422,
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
        source: 'PROPOSAL',
      });
    });

    it('should throw if a signature is not a valid hex bytes string', async () => {
      const chain = chainBuilder().build();
      const privateKey = generatePrivateKey();
      const signer = privateKeyToAccount(privateKey);
      const safe = safeBuilder().with('owners', [signer.address]).build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      transaction.confirmations![0].signature =
        transaction.confirmations![0].signature?.slice(0, 129) as Address;
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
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
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      transaction.confirmations![0].signature =
        transaction.confirmations![0].signature?.slice(0, 128) as Address;
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', '0xdeadbeef')
        .build();

      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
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
        const transaction = await multisigTransactionBuilder()
          .with('safe', safe.address)
          .with('nonce', safe.nonce)
          .with('operation', Operation.CALL)
          .buildWithConfirmations({
            chainId: chain.chainId,
            safe,
            signers: [signer],
            signatureType,
          });
        const v = transaction.confirmations?.[0].signature?.slice(-2);
        const proposeTransactionDto = proposeTransactionDtoBuilder()
          .with('to', transaction.to)
          .with('value', transaction.value)
          .with('data', transaction.data)
          .with('nonce', transaction.nonce.toString())
          .with('operation', transaction.operation)
          .with('safeTxGas', transaction.safeTxGas!.toString())
          .with('baseGas', transaction.baseGas!.toString())
          .with('gasPrice', transaction.gasPrice as string)
          .with('gasToken', transaction.gasToken as Address)
          .with('refundReceiver', transaction.refundReceiver)
          .with('safeTxHash', transaction.safeTxHash)
          .with('sender', transaction.confirmations![0].owner)
          .with('signature', `0x${'-'.repeat(128)}${v}`)
          .build();
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
        networkService.get.mockImplementation(({ url }) => {
          switch (url) {
            case getChainUrl:
              return Promise.resolve({ data: rawify(chain), status: 200 });
            case getMultisigTransactionUrl:
              return Promise.resolve({
                data: rawify(
                  safeQueueMultisigTransactionFrom(
                    transaction,
                    chain.chainId,
                  ).build(),
                ),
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
            `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
          )
          .send(proposeTransactionDto)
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
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
        });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', signer.address)
        .with(
          'signature',
          getMalformedSignature('Insufficient length for dynamic part'),
        )
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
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
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers: [signer],
          signatureType: SignatureType.EthSign,
        });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', transaction.confirmations![0].owner)
        .with('signature', transaction.confirmations![0].signature)
        .build();
      transaction.confirmations = [];
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'eth_sign is disabled',
          statusCode: 422,
        });

      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('should not throw if the eth_sign signature is an existing signature', async () => {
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
      const signers = Array.from(
        { length: faker.number.int({ min: 2, max: 5 }) },
        () => {
          const privateKey = generatePrivateKey();
          return privateKeyToAccount(privateKey);
        },
      );
      const safe = safeBuilder()
        .with(
          'owners',
          signers.map((s) => s.address),
        )
        .build();
      const safeApps = [safeAppBuilder().build()];
      const contractPage = pageBuilder()
        .with('results', [contractBuilder().build()])
        .build();
      const transaction = multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .with('confirmations', [])
        .build();
      const dataDecoded = dataDecodedBuilder().build();
      transaction.safeTxHash = getSafeTxHash({
        chainId: chain.chainId,
        safe,
        transaction,
      });
      const ethSignSignature = await getSignature({
        signer: signers[0],
        hash: transaction.safeTxHash,
        signatureType: SignatureType.EthSign,
      });
      // First confirmation is eth_sign
      transaction.confirmations?.push(
        confirmationBuilder()
          .with('owner', signers[0].address)
          .with('signature', ethSignSignature)
          .with('signatureType', SignatureType.EthSign)
          .build(),
      );
      for (const signer of signers.slice(1)) {
        const signatureType = faker.helpers.arrayElement([
          SignatureType.ApprovedHash,
          SignatureType.ContractSignature,
          SignatureType.Eoa,
        ]);
        const signature = await getSignature({
          signer,
          hash: transaction.safeTxHash,
          signatureType,
        });
        transaction.confirmations?.push(
          confirmationBuilder()
            .with('owner', signer.address)
            .with('signature', signature)
            .with('signatureType', signatureType)
            .build(),
        );
      }
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        // Sender is the last signer
        .with('sender', transaction.confirmations!.at(-1)!.owner)
        .with(
          'signature',
          // eth_sign is included in concatenated proposal
          concat(
            transaction.confirmations!.map(
              (confirmation) => confirmation.signature as Hex,
            ),
          ),
        )
        .build();
      const transactions = pageBuilder().build();
      const token = tokenBuilder().build();
      const gasToken = tokenBuilder().build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getMultisigTransactionsUrl = `${chain.transactionService}/api/v2/safes/${safe.address}/multisig-transactions/`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      const getSafeAppsUrl = `${safeConfigUrl}/api/v1/safe-apps/`;
      const getContractUrl = `${safeDecoderUrl}/api/v1/contracts/${transaction.to}`;
      const getTokenUrl = `${chain.transactionService}/api/v1/tokens/${transaction.to}/`;
      const getGasTokenContractUrl = `${chain.transactionService}/api/v1/tokens/${transaction.gasToken}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getMultisigTransactionsUrl:
            return Promise.resolve({ data: rawify(transactions), status: 200 });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getSafeAppsUrl:
            return Promise.resolve({ data: rawify(safeApps), status: 200 });
          case getContractUrl:
            return Promise.resolve({ data: rawify(contractPage), status: 200 });
          case getTokenUrl:
            return Promise.resolve({ data: rawify(token), status: 200 });
          case getGasTokenContractUrl:
            return Promise.resolve({ data: rawify(gasToken), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      networkService.post.mockImplementation(({ url }) => {
        const proposeTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions`;
        const getDataDecodedUrl = `${safeDecoderUrl}/api/v1/data-decoder`;
        switch (url) {
          case proposeTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 201,
            });
          case getDataDecodedUrl:
            return Promise.resolve({ data: rawify(dataDecoded), status: 200 });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(200)
        .expect(({ body }) =>
          expect(body).toEqual(
            expect.objectContaining({
              txId: `multisig_${safe.address}_${transaction.safeTxHash}`,
            }),
          ),
        );
    });

    it('should throw and log if the signer is not the sender', async () => {
      const chain = chainBuilder().build();
      const [sender, ...signers] = Array.from(
        { length: faker.number.int({ min: 2, max: 5 }) },
        () => {
          const privateKey = generatePrivateKey();
          return privateKeyToAccount(privateKey);
        },
      );
      const safe = safeBuilder()
        .with(
          'owners',
          signers.map((s) => s.address),
        )
        .build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safe.address)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId: chain.chainId,
          safe,
          signers,
        });
      const signature = await getSignature({
        signer: sender,
        hash: transaction.safeTxHash,
        signatureType: faker.helpers.enumValue(SignatureType),
      });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', getAddress(faker.finance.ethereumAddress()))
        .with('signature', signature)
        .build();
      const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
      const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
      const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
      networkService.get.mockImplementation(({ url }) => {
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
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
          `/v1/chains/${chain.chainId}/transactions/${safe.address}/propose`,
        )
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Invalid signature',
          statusCode: 422,
        });

      expect(loggingService.error).toHaveBeenCalledWith({
        event: 'Recovered address does not match signer',
        chainId: chain.chainId,
        safeAddress: safe.address,
        safeVersion: safe.version,
        safeTxHash: transaction.safeTxHash,
        signerAddress: proposeTransactionDto.sender,
        signature: proposeTransactionDto.signature,
        type: 'TRANSACTION_VALIDITY',
        source: 'PROPOSAL',
      });
    });

    it('should throw and log if the signers are not all owners or delegates', async () => {
      const chainId = faker.string.numeric();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const chain = chainBuilder().with('chainId', chainId).build();
      const [delegate, ...signers] = Array.from(
        { length: faker.number.int({ min: 2, max: 5 }) },
        () => {
          const privateKey = generatePrivateKey();
          return privateKeyToAccount(privateKey);
        },
      );
      const safe = safeBuilder()
        .with('address', safeAddress)
        .with(
          'owners',
          signers.map((s) => s.address),
        )
        .build();
      const transaction = await multisigTransactionBuilder()
        .with('safe', safeAddress)
        .with('nonce', safe.nonce)
        .with('operation', Operation.CALL)
        .buildWithConfirmations({
          chainId,
          safe,
          signers,
        });
      const signature = await getSignature({
        signer: delegate,
        hash: transaction.safeTxHash,
        signatureType: faker.helpers.enumValue(SignatureType),
      });
      const proposeTransactionDto = proposeTransactionDtoBuilder()
        .with('to', transaction.to)
        .with('value', transaction.value)
        .with('data', transaction.data)
        .with('nonce', transaction.nonce.toString())
        .with('operation', transaction.operation)
        .with('safeTxGas', transaction.safeTxGas!.toString())
        .with('baseGas', transaction.baseGas!.toString())
        .with('gasPrice', transaction.gasPrice as string)
        .with('gasToken', transaction.gasToken as Address)
        .with('refundReceiver', transaction.refundReceiver)
        .with('safeTxHash', transaction.safeTxHash)
        .with('sender', delegate.address)
        .with('signature', signature)
        .build();
      const delegates = pageBuilder<SafeQueueDelegate>()
        .with('results', [])
        .build();
      networkService.get.mockImplementation(({ url }) => {
        const getChainUrl = `${safeConfigUrl}/api/v1/chains/${chain.chainId}`;
        const getMultisigTransactionUrl = `${queueBaseUri}/api/v1/multisig-transactions/${proposeTransactionDto.safeTxHash}`;
        const getSafeUrl = `${chain.transactionService}/api/v1/safes/${safe.address}/`;
        const getDelegatesUrl = `${queueBaseUri}/api/v1/delegates`;
        switch (url) {
          case getChainUrl:
            return Promise.resolve({ data: rawify(chain), status: 200 });
          case getMultisigTransactionUrl:
            return Promise.resolve({
              data: rawify(
                safeQueueMultisigTransactionFrom(
                  transaction,
                  chain.chainId,
                ).build(),
              ),
              status: 200,
            });
          case getSafeUrl:
            return Promise.resolve({ data: rawify(safe), status: 200 });
          case getDelegatesUrl:
            return Promise.resolve({
              data: rawify(delegates),
              status: 200,
            });
          default:
            return Promise.reject(new Error(`Could not match ${url}`));
        }
      });
      await request(app.getHttpServer())
        .post(`/v1/chains/${chainId}/transactions/${safeAddress}/propose`)
        .send(proposeTransactionDto)
        .expect(422)
        .expect({
          message: 'Invalid signature',
          statusCode: 422,
        });

      expect(loggingService.error).toHaveBeenCalledWith({
        event: 'Recovered address does not match signer',
        chainId: chain.chainId,
        safeAddress: safe.address,
        safeVersion: safe.version,
        safeTxHash: transaction.safeTxHash,
        signerAddress: proposeTransactionDto.sender,
        signature: proposeTransactionDto.signature,
        type: 'TRANSACTION_VALIDITY',
        source: 'PROPOSAL',
      });
    });
  });
});
