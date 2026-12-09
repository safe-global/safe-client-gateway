// SPDX-License-Identifier: FSL-1.1-MIT
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Address, getAddress, type PublicClient } from 'viem';
import type { MockedObject } from 'vitest';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import { BlockchainModule } from '#/modules/blockchain/blockchain.module';
import type { FakeBlockchainApiManager } from '#/modules/blockchain/datasources/__tests__/fake.blockchain-api.manager';
import { TestBlockchainApiManagerModule } from '#/modules/blockchain/datasources/__tests__/test.blockchain-api.manager';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import {
  walletApprovalBuilder,
  walletApprovalsPageBuilder,
} from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import type { WalletApprovalsPage } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';
import { erc20TokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import type { Token } from '#/modules/tokens/domain/entities/token.entity';
import { rawify } from '#/validation/entities/raw.entity';

const SUPPORTED_CHAIN_IDS = ['1', '137', '11155111'];

describe('TokenApprovalsController', () => {
  const defaultConfiguration = configuration();

  describe('with features.tokenApprovals=false', () => {
    let app: INestApplication<Server>;

    beforeAll(async () => {
      const testConfiguration = (): typeof defaultConfiguration => ({
        ...defaultConfiguration,
        features: { ...defaultConfiguration.features, tokenApprovals: false },
      });
      const moduleFixture = await createTestModule({
        config: testConfiguration,
      });
      app = await new TestAppProvider().provide(moduleFixture);
      await initTestApplication(app);
    });

    afterAll(async () => {
      await app.close();
    });

    it('does not serve the route', async () => {
      const chainId = faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS);
      const safeAddress = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .get(`/v1/chains/${chainId}/safes/${safeAddress}/token-approvals`)
        .expect(404);
    });
  });

  describe('with features.tokenApprovals=true', () => {
    const rateLimitMax = 3;
    let app: INestApplication<Server>;
    let networkService: MockedObject<INetworkService>;
    let blockchainApiManager: FakeBlockchainApiManager;
    let multicall: ReturnType<typeof vi.fn>;
    const safeConfigUrl = defaultConfiguration.safeConfig.baseUri;
    const moralisBaseUri = defaultConfiguration.tokenApprovals.moralis.baseUri;

    function moralisUrl(address: Address): string {
      return `${moralisBaseUri}/wallets/${address}/approvals`;
    }

    function mockNetwork(args: {
      chain: Chain;
      safeAddress: Address;
      page: WalletApprovalsPage;
      moralisStatus?: number;
      tokens?: Array<Token>;
    }): void {
      networkService.get.mockImplementation(({ url }) => {
        const token = args.tokens?.find(
          ({ address }) =>
            url ===
            `${args.chain.transactionService}/api/v1/tokens/${address}/`,
        );
        if (token) {
          return Promise.resolve({ data: rawify(token), status: 200 });
        }
        if (url === moralisUrl(args.safeAddress) && args.moralisStatus) {
          return Promise.reject(
            new NetworkResponseError(new URL(url), {
              status: args.moralisStatus,
            } as Response),
          );
        }
        switch (url) {
          case `${safeConfigUrl}/api/v1/chains`:
            return Promise.resolve({
              data: rawify(
                pageBuilder()
                  .with('results', [args.chain])
                  .with('next', null)
                  .build(),
              ),
              status: 200,
            });
          case `${safeConfigUrl}/api/v1/chains/${args.chain.chainId}`:
            return Promise.resolve({ data: rawify(args.chain), status: 200 });
          case `${args.chain.transactionService}/api/v1/safes/${args.safeAddress}/`:
            return Promise.resolve({
              data: rawify(
                safeBuilder().with('address', args.safeAddress).build(),
              ),
              status: 200,
            });
          case moralisUrl(args.safeAddress):
            return Promise.resolve({ data: rawify(args.page), status: 200 });
          default:
            return Promise.reject(
              new NetworkResponseError(new URL(url), {
                status: 404,
              } as Response),
            );
        }
      });
    }

    beforeEach(async () => {
      vi.resetAllMocks();
      const testConfiguration = (): typeof defaultConfiguration => ({
        ...defaultConfiguration,
        features: { ...defaultConfiguration.features, tokenApprovals: true },
        tokenApprovals: {
          ...defaultConfiguration.tokenApprovals,
          rateLimit: {
            ...defaultConfiguration.tokenApprovals.rateLimit,
            max: rateLimitMax,
          },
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
      networkService = moduleFixture.get(NetworkService);
      blockchainApiManager = moduleFixture.get(IBlockchainApiManager);
      multicall = vi.fn();
      blockchainApiManager.getUncachedApi.mockResolvedValue({
        multicall,
      } as unknown as PublicClient);
      app = await new TestAppProvider().provide(moduleFixture);
      await initTestApplication(app);
    });

    afterEach(async () => {
      await app.close();
    });

    it('returns the open approvals of a Safe with their current allowance', async () => {
      const chain = chainBuilder()
        .with('chainId', faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS))
        .build();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const [open, revoked] = [
        walletApprovalBuilder().build(),
        walletApprovalBuilder().build(),
      ];
      const page = walletApprovalsPageBuilder()
        .with('cursor', null)
        .with('result', [open, revoked])
        .build();
      const allowance = faker.number.bigInt({ min: 1n });
      const decimals = faker.number.int({ min: 0, max: 18 });
      mockNetwork({ chain, safeAddress, page });
      multicall.mockResolvedValue([
        { status: 'success', result: allowance },
        { status: 'success', result: decimals },
        { status: 'success', result: BigInt(0) },
        { status: 'success', result: decimals },
      ]);

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safeAddress}/token-approvals`)
        .expect(200)
        .expect({
          results: [
            {
              token: {
                address: open.token.address,
                name: open.token.name,
                symbol: open.token.symbol,
                decimals,
                logoUri: open.token.logo,
                possibleSpam: open.token.possible_spam,
              },
              spender: {
                address: open.spender.address,
                name: open.spender.entity,
              },
              allowance: allowance.toString(),
            },
          ],
          isComplete: true,
        });

      expect(networkService.get).toHaveBeenCalledWith({
        url: moralisUrl(safeAddress),
        networkRequest: {
          headers: {
            'X-API-Key': defaultConfiguration.tokenApprovals.moralis.apiKey,
          },
          params: {
            chain:
              defaultConfiguration.tokenApprovals.moralis.chains[chain.chainId],
            limit: defaultConfiguration.tokenApprovals.moralis.pageSize,
          },
          timeout:
            defaultConfiguration.tokenApprovals.moralis.timeoutMilliseconds,
        },
      });
      expect(blockchainApiManager.getUncachedApi).toHaveBeenCalledWith({
        chainId: chain.chainId,
        timeoutMilliseconds:
          defaultConfiguration.tokenApprovals.rpcTimeoutMilliseconds,
        retryCount: 0,
      });
    });

    it('returns 400 for an unsupported chain without any upstream call', async () => {
      const chainId = faker.string.numeric({ length: 8 });
      const safeAddress = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .get(`/v1/chains/${chainId}/safes/${safeAddress}/token-approvals`)
        .expect(400)
        .expect({
          statusCode: 400,
          message: `Token approvals are not supported on chain ${chainId}`,
        });

      expect(networkService.get).not.toHaveBeenCalled();
      expect(blockchainApiManager.getUncachedApi).not.toHaveBeenCalled();
    });

    it('returns 404 for an address that is not a Safe without calling Moralis', async () => {
      const chain = chainBuilder()
        .with('chainId', faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS))
        .build();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const otherAddress = getAddress(faker.finance.ethereumAddress());
      mockNetwork({
        chain,
        safeAddress,
        page: walletApprovalsPageBuilder().build(),
      });

      await request(app.getHttpServer())
        .get(
          `/v1/chains/${chain.chainId}/safes/${otherAddress}/token-approvals`,
        )
        .expect(404);

      expect(networkService.get).not.toHaveBeenCalledWith(
        expect.objectContaining({ url: moralisUrl(otherAddress) }),
      );
    });

    it('returns 422 for an invalid address', async () => {
      const chainId = faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS);

      await request(app.getHttpServer())
        .get(`/v1/chains/${chainId}/safes/${faker.word.noun()}/token-approvals`)
        .expect(422);

      expect(networkService.get).not.toHaveBeenCalled();
    });

    it('returns 422 for an invalid chain ID without any upstream call', async () => {
      const safeAddress = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .get(
          `/v1/chains/${faker.string.alpha({ length: 8 })}/safes/${safeAddress}/token-approvals`,
        )
        .expect(422);

      expect(networkService.get).not.toHaveBeenCalled();
      expect(blockchainApiManager.getUncachedApi).not.toHaveBeenCalled();
    });

    it('shows the Transaction Service logo of a token it knows', async () => {
      const chain = chainBuilder()
        .with('chainId', faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS))
        .build();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const approval = walletApprovalBuilder().build();
      const token = erc20TokenBuilder()
        .with('address', approval.token.address)
        .build();
      mockNetwork({
        chain,
        safeAddress,
        page: walletApprovalsPageBuilder().with('result', [approval]).build(),
        tokens: [token],
      });
      multicall.mockResolvedValue([
        { status: 'success', result: faker.number.bigInt({ min: 1n }) },
        { status: 'success', result: faker.number.int({ min: 0, max: 18 }) },
      ]);

      const response = await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safeAddress}/token-approvals`)
        .expect(200);

      expect(response.body.results[0].token.logoUri).toBe(token.logoUri);
    });

    it('returns 503 when Moralis rejects the request', async () => {
      const chain = chainBuilder()
        .with('chainId', faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS))
        .build();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      const moralisStatus = faker.helpers.arrayElement([401, 402, 429]);
      mockNetwork({
        chain,
        safeAddress,
        page: walletApprovalsPageBuilder().build(),
        moralisStatus,
      });

      await request(app.getHttpServer())
        .get(`/v1/chains/${chain.chainId}/safes/${safeAddress}/token-approvals`)
        .expect(503)
        .expect({
          code: 503,
          message: `Token approvals provider unavailable (status ${moralisStatus})`,
        });
    });

    it('returns 429 once a client exceeds the rate limit', async () => {
      const chain = chainBuilder()
        .with('chainId', faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS))
        .build();
      const safeAddress = getAddress(faker.finance.ethereumAddress());
      mockNetwork({
        chain,
        safeAddress,
        page: walletApprovalsPageBuilder().with('result', []).build(),
      });
      const path = `/v1/chains/${chain.chainId}/safes/${safeAddress}/token-approvals`;

      for (let i = 0; i < rateLimitMax; i++) {
        await request(app.getHttpServer()).get(path).expect(200);
      }
      networkService.get.mockClear();

      await request(app.getHttpServer()).get(path).expect(429);

      expect(networkService.get).not.toHaveBeenCalled();
    });
  });

  describe('with CAPTCHA enabled', () => {
    let app: INestApplication<Server>;
    let networkService: MockedObject<INetworkService>;

    beforeEach(async () => {
      vi.resetAllMocks();
      const testConfiguration = (): typeof defaultConfiguration => ({
        ...defaultConfiguration,
        features: { ...defaultConfiguration.features, tokenApprovals: true },
        captcha: {
          enabled: true,
          secretKey: faker.string.alphanumeric(32),
        },
      });
      const moduleFixture = await createTestModule({
        config: testConfiguration,
      });
      networkService = moduleFixture.get(NetworkService);
      app = await new TestAppProvider().provide(moduleFixture);
      await initTestApplication(app);
    });

    afterEach(async () => {
      await app.close();
    });

    it('returns 401 without a CAPTCHA token and calls no upstream', async () => {
      const chainId = faker.helpers.arrayElement(SUPPORTED_CHAIN_IDS);
      const safeAddress = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .get(`/v1/chains/${chainId}/safes/${safeAddress}/token-approvals`)
        .expect(401);

      expect(networkService.get).not.toHaveBeenCalled();
    });
  });
});
