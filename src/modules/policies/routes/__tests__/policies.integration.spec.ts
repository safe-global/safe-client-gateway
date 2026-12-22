// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import { type Address, getAddress, type Hex, zeroAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import {
  createSpaceForSigner,
  grantEntitlements,
} from '#/__tests__/util/space-fixtures';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { getAllMultiSendDeployments } from '#/domain/common/utils/deployments';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import {
  addDelegateEncoder,
  setAllowanceEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/allowance-module-encoder.builder';
import {
  multiSendEncoder,
  multiSendTransactionsEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/multi-send-encoder.builder';
import { setGuardEncoder } from '#/modules/contracts/domain/__tests__/encoders/safe-encoder.builder';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';
import { EntitlementsService } from '#/modules/entitlements/routes/entitlements.service';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { getPolicyContractOfType } from '#/modules/policies/domain/__tests__/policy-deployments.helper';
import {
  applyConfigurationEncoder,
  configureImmediatelyEncoder,
  invalidateRootEncoder,
  requestConfigurationEncoder,
  setModuleGuardEncoder,
} from '#/modules/policies/domain/contracts/__tests__/encoders/safe-policy-guard-encoder.builder';
import { withNullTokenMetadata } from '#/modules/policies/domain/entities/__tests__/pending-policy.builder';
import { policyConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/policy-configuration.builder';
import {
  rawIndexerConfigurationRootBuilder,
  rawIndexerRootRequestBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import { rawIndexerGuardEnforcedPolicyBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/guard-enforced-policy.builder';
import {
  rawIndexerMetaBuilder,
  rawPolicyIndexerResponse,
} from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import type {
  RawIndexerSafeAllowance,
  RawIndexerSafeDelegate,
} from '#/modules/policies/domain/entities/indexer/__tests__/safe-allowance.builder';
import {
  rawIndexerSafeAllowanceBuilder,
  rawIndexerSafeDelegateBuilder,
} from '#/modules/policies/domain/entities/indexer/__tests__/safe-allowance.builder';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import {
  getPolicyContracts,
  getSafePolicyGuardDeployments,
} from '#/modules/policies/domain/policy-deployments.constants';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import {
  multisigTransactionBuilder,
  toJson as multisigTransactionToJson,
} from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { confirmationBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction-confirmation.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { safeQueueMultisigTransactionFrom } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import { safeQueueDelegateFrom } from '#/modules/safe-queue/entities/__tests__/safe-queue-delegate.builder';
import type { SafeQueueDelegate } from '#/modules/safe-queue/entities/delegate.entity';
import type { SafeQueueMultisigTransactionEntity } from '#/modules/safe-queue/entities/multisig-transaction.entity';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
import { erc20TokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import type { Token } from '#/modules/tokens/domain/entities/token.entity';
import { rawify } from '#/validation/entities/raw.entity';

const SEPOLIA_CHAIN_ID = '11155111';

const DAY_IN_MINUTES = 1440;
const MILLISECONDS_IN_MINUTE = 60_000;
const POLYGON_CHAIN_ID = '137';
// Pinned: the faker mirror randomises it, and one test fills it.
const MAX_CONFIGURATION_REQUESTS_PER_SPACE = 20;
const KNOWN_POLICY = faker.helpers.arrayElement(
  getPolicyContracts(SEPOLIA_CHAIN_ID),
);
// The ERC20TransferPolicy of the policy-engine deployment CGW recognises.
const ERC20_TRANSFER_POLICY = getPolicyContractOfType(
  SEPOLIA_CHAIN_ID,
  PolicyType.Erc20Transfer,
);

function randomSepoliaMultiSendAddress(): Address {
  return faker.helpers.arrayElement(
    getAllMultiSendDeployments({ chainId: SEPOLIA_CHAIN_ID }),
  );
}

describe('Space Policies Controller', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let networkService: MockedObject<INetworkService>;
  let postgresDatabaseService: PostgresDatabaseService;
  let entitlementsService: EntitlementsService;
  let safeConfigUrl: string;
  let indexerBaseUri: string;
  let queueBaseUri: string;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);
  });

  afterAll(async () => {
    if (testDatabase) {
      await testDbFactory.destroyTestDatabase(testDatabase);
    }
  });

  const chain = chainBuilder().with('chainId', SEPOLIA_CHAIN_ID).build();
  const polygonChain = chainBuilder().with('chainId', POLYGON_CHAIN_ID).build();
  const safeAddress = getAddress(faker.finance.ethereumAddress());
  const polygonSafeAddress = getAddress(faker.finance.ethereumAddress());
  const allowanceModule = getAddress(faker.finance.ethereumAddress());
  const safePolicyGuard = getAddress(faker.finance.ethereumAddress());
  const [knownSafePolicyGuard] =
    getSafePolicyGuardDeployments(SEPOLIA_CHAIN_ID);
  const owner = privateKeyToAccount(generatePrivateKey());
  const SEPOLIA_ALLOWANCE_MODULE = getAddress(
    '0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134',
  );
  const txServiceUrl = chain.transactionService;

  /**
   * Signs up a user, creates a space on a plan that grants `policies` (unless
   * `withPolicies` is false) and adds `safeAddress` to it.
   *
   * @returns the access token of the space admin, the space UUID and its ID
   */
  async function createSpaceWithSafe(args: {
    withSafe: boolean;
    withSafeOnPolygon?: boolean;
    withPolicies?: boolean;
  }): Promise<{ accessToken: string; spaceId: string; id: number }> {
    const {
      accessToken,
      spaceUuid: spaceId,
      spaceId: id,
    } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });
    if (args.withPolicies ?? true) {
      await grantPolicies(id);
    }

    if (args.withSafe) {
      const safes = [{ chainId: SEPOLIA_CHAIN_ID, address: safeAddress }];
      if (args.withSafeOnPolygon) {
        safes.push({
          chainId: POLYGON_CHAIN_ID,
          address: polygonSafeAddress,
        });
      }
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes })
        .expect(201);
    }

    return { accessToken, spaceId, id };
  }

  async function grantPolicies(spaceId: number): Promise<void> {
    await grantEntitlements({
      entitlementsService,
      spaceId,
      entitlements: [{ featureKey: 'policies', quota: null }],
    });
  }

  async function dropPlan(spaceId: number): Promise<void> {
    await grantEntitlements({ entitlementsService, spaceId, entitlements: [] });
  }

  /**
   * The chains, the Safes with the allowance module enabled, and the delegate
   * registrations and queue the Safe Queue Service holds for them.
   *
   * @returns the Sepolia Safe, owned by {@link owner}
   */
  function mockUpstream(
    args: {
      modules?: Array<`0x${string}`>;
      delegates?: Array<Delegate>;
      /** Makes the delegates endpoint fail, leaving every other stub intact. */
      delegatesUnavailable?: boolean;
      queuedTransactions?: Array<MultisigTransaction>;
      /** The Safe's executed transactions, as the Transaction Service lists them. */
      executedTransactions?: Array<MultisigTransaction>;
      tokens?: Array<Token>;
      tokenNotFoundAddresses?: Array<string>;
      /** The transaction-guard slot; the guard under test unless given. */
      guard?: `0x${string}`;
      /** The module-guard slot; empty (the zero address) unless given. */
      moduleGuard?: `0x${string}`;
      /** The threshold of the Safes; random unless given. */
      threshold?: number;
    } = {},
  ): Safe {
    const modules = args.modules ?? [allowanceModule];
    const guard = args.guard ?? safePolicyGuard;
    const moduleGuard = args.moduleGuard ?? zeroAddress;
    const delegates = args.delegates ?? [];
    const queuedTransactions = args.queuedTransactions ?? [];
    const executedTransactions = args.executedTransactions ?? [];
    const tokens = args.tokens ?? [];
    const tokenNotFoundAddresses = args.tokenNotFoundAddresses ?? [];
    const safeBase = (): ReturnType<typeof safeBuilder> => {
      const builder = safeBuilder()
        .with('modules', modules)
        .with('guard', guard)
        .with('moduleGuard', moduleGuard);
      return args.threshold === undefined
        ? builder
        : builder.with('threshold', args.threshold);
    };
    const safe = safeBase()
      .with('address', safeAddress)
      .with('owners', [owner.address])
      .build();
    const polygonSafe = safeBase().with('address', polygonSafeAddress).build();

    networkService.get.mockImplementation(({ url, networkRequest }) => {
      if (
        url.startsWith(`${safeConfigUrl}/api/v1/chains/${POLYGON_CHAIN_ID}`)
      ) {
        return Promise.resolve({ data: rawify(polygonChain), status: 200 });
      }
      if (
        url.startsWith(`${safeConfigUrl}/api/v2/chains/${POLYGON_CHAIN_ID}`)
      ) {
        return Promise.resolve({ data: rawify(polygonChain), status: 200 });
      }
      if (url.startsWith(`${safeConfigUrl}/api/v1/chains`)) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (url.startsWith(`${safeConfigUrl}/api/v2/chains`)) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
      }
      if (url === `${txServiceUrl}/api/v1/safes/${safeAddress}/`) {
        return Promise.resolve({ data: rawify(safe), status: 200 });
      }
      if (
        url ===
        `${polygonChain.transactionService}/api/v1/safes/${polygonSafeAddress}/`
      ) {
        return Promise.resolve({ data: rawify(polygonSafe), status: 200 });
      }
      // The proposer half.
      if (url === `${queueBaseUri}/api/v1/delegates`) {
        if (args.delegatesUnavailable) {
          return Promise.reject(new Error('Service unavailable'));
        }
        const chainId = String(networkRequest?.params?.chainId);
        return Promise.resolve({
          data: rawify(
            pageBuilder<SafeQueueDelegate>()
              .with(
                'results',
                delegates.map((delegate) =>
                  safeQueueDelegateFrom(delegate, chainId).build(),
                ),
              )
              .with('next', null)
              .build(),
          ),
          status: 200,
        });
      }
      if (
        url === `${queueBaseUri}/api/v1/multisig-transactions/queue` &&
        networkRequest?.params?.safes === `${safeAddress}:${SEPOLIA_CHAIN_ID}`
      ) {
        return Promise.resolve({
          data: rawify(
            pageBuilder<SafeQueueMultisigTransactionEntity>()
              .with(
                'results',
                queuedTransactions.map((transaction) =>
                  safeQueueMultisigTransactionFrom(
                    transaction,
                    SEPOLIA_CHAIN_ID,
                  ).build(),
                ),
              )
              .with('next', null)
              .build(),
          ),
          status: 200,
        });
      }
      if (
        url ===
        `${txServiceUrl}/api/v2/safes/${safeAddress}/multisig-transactions/`
      ) {
        return Promise.resolve({
          data: rawify(
            pageBuilder()
              .with(
                'results',
                executedTransactions.map(multisigTransactionToJson),
              )
              .with('next', null)
              .build(),
          ),
          status: 200,
        });
      }
      const token = tokens.find(
        (item) => url === `${txServiceUrl}/api/v1/tokens/${item.address}/`,
      );
      if (token) {
        return Promise.resolve({ data: rawify(token), status: 200 });
      }
      if (
        tokenNotFoundAddresses.some(
          (address) => url === `${txServiceUrl}/api/v1/tokens/${address}/`,
        )
      ) {
        return Promise.reject(
          new NetworkResponseError(new URL(url), { status: 404 } as Response),
        );
      }
      return Promise.reject(new Error(`No matching rule for url: ${url}`));
    });

    return safe;
  }

  /**
   * Serves {@link transaction} by its hash: the Safe Queue Service holds it,
   * and the Transaction Service too once it is executed.
   */
  function mockMultisigTransaction(transaction: MultisigTransaction): void {
    const fallback = networkService.get.getMockImplementation();
    networkService.get.mockImplementation((args) => {
      if (
        args.url ===
        `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}`
      ) {
        return Promise.resolve({
          data: rawify(
            safeQueueMultisigTransactionFrom(transaction, SEPOLIA_CHAIN_ID)
              .with(
                'txHash',
                transaction.isExecuted ? transaction.transactionHash : null,
              )
              .build(),
          ),
          status: 200,
        });
      }
      if (
        transaction.isExecuted &&
        args.url ===
          `${txServiceUrl}/api/v2/multisig-transactions/${transaction.safeTxHash}/`
      ) {
        return Promise.resolve({
          data: rawify(multisigTransactionToJson(transaction)),
          status: 200,
        });
      }
      return fallback!(args);
    });
  }

  /** The Policy Indexer's answer for this Safe. */
  function mockIndexer(state: Record<string, Array<unknown>>): void {
    networkService.post.mockImplementation(({ url }) => {
      if (url === `${indexerBaseUri}/v1/graphql`) {
        return Promise.resolve({ data: rawify({ data: state }), status: 200 });
      }
      return Promise.reject(new Error(`No matching rule for url: ${url}`));
    });
  }

  function anOpenWindowStart(): number {
    return Math.floor(Date.now() / MILLISECONDS_IN_MINUTE) - 1;
  }

  /**
   * A store payload backed by a transaction queued on {@link safe} that
   * requests `requestedRoot` (the configurations' root unless given), served
   * by the Transaction Service and signed by {@link owner}.
   */
  async function payload(args: {
    safe: Safe;
    policy?: Address;
    requestedRoot?: Hex;
    isExecuted?: boolean;
  }): Promise<{
    root: Hex;
    transaction: MultisigTransaction;
    body: {
      configurations: Array<PolicyConfiguration>;
      safeTxHash: Hex;
    };
  }> {
    const configurations: [PolicyConfiguration] = [
      policyConfigurationBuilder()
        .with('policy', args.policy ?? KNOWN_POLICY)
        .build(),
    ];
    const root = configurationRoot(configurations);
    const transaction = await multisigTransactionBuilder()
      .with('safe', args.safe.address)
      .with('to', knownSafePolicyGuard)
      .with(
        'data',
        requestConfigurationEncoder()
          .with('configureRoot', args.requestedRoot ?? root)
          .encode(),
      )
      .with('operation', Operation.CALL)
      .with('isExecuted', args.isExecuted ?? false)
      .with('nonce', args.safe.nonce)
      .buildWithConfirmations({
        chainId: SEPOLIA_CHAIN_ID,
        safe: args.safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    mockMultisigTransaction(transaction);
    return {
      root,
      transaction,
      body: { configurations, safeTxHash: transaction.safeTxHash },
    };
  }

  /** A well-formed body for a request rejected before it is verified. */
  function unverifiedBody(policy: Address = KNOWN_POLICY): {
    configurations: Array<PolicyConfiguration>;
    safeTxHash: Hex;
  } {
    return {
      configurations: [
        policyConfigurationBuilder().with('policy', policy).build(),
      ],
      safeTxHash: faker.string.hexadecimal({
        length: 64,
        casing: 'lower',
      }) as Hex,
    };
  }

  function anAllowance(): ReturnType<typeof rawIndexerSafeAllowanceBuilder> {
    return rawIndexerSafeAllowanceBuilder()
      .with('chainId', Number(SEPOLIA_CHAIN_ID))
      .with('safe', safeAddress)
      .with('module', allowanceModule)
      .with('moduleVersion', '0.1.0')
      .with('amount', '1000')
      .with('spent', '250')
      .with('remaining', '750')
      .with('resetTimeMinutes', String(DAY_IN_MINUTES))
      .with('resetPhase', 'EXACT');
  }

  /**
   * The registrations that let the spenders of {@link allowances} spend now.
   *
   * The allowance row no longer carries the flag, so a state with allowances and
   * no delegates reports every spender as inactive.
   */
  function registrationsFor(
    allowances: ReadonlyArray<RawIndexerSafeAllowance>,
  ): Array<RawIndexerSafeDelegate> {
    return allowances.map((allowance) =>
      rawIndexerSafeDelegateBuilder()
        .with('chainId', allowance.chainId)
        .with('safe', allowance.safe)
        .with('module', allowance.module)
        .with('delegate', allowance.delegate)
        .with('active', true)
        .build(),
    );
  }

  beforeEach(async () => {
    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      db: {
        ...defaultConfiguration.db,
        connection: {
          ...defaultConfiguration.db.connection,
          postgres: {
            ...defaultConfiguration.db.connection.postgres,
            database: testDatabaseName,
          },
        },
      },
      policies: {
        ...defaultConfiguration.policies,
        maxConfigurationRequestsPerSpace: MAX_CONFIGURATION_REQUESTS_PER_SPACE,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      guards: [
        {
          originalGuard: SpacesCreationRateLimitGuard,
          testGuard: { canActivate: (): true => true },
        },
      ],
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });

    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    networkService = moduleFixture.get(NetworkService);
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
    entitlementsService = moduleFixture.get(EntitlementsService);
    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    indexerBaseUri = configurationService.getOrThrow(
      'policies.indexer.baseUri',
    );
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app.close();
  });

  describe('GET /v1/spaces/:spaceId/policies/active', () => {
    const policyTypes = Object.values(PolicyType).join(',');

    it('should return the policies of every safe in the space, in one indexer read', async () => {
      const sepolia = anAllowance().build();
      const polygon = anAllowance()
        .with('chainId', Number(POLYGON_CHAIN_ID))
        .with('safe', polygonSafeAddress)
        .with('moduleVersion', '0.1.1')
        .build();
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          _meta: [
            rawIndexerMetaBuilder()
              .with('chainId', Number(SEPOLIA_CHAIN_ID))
              .build(),
            rawIndexerMetaBuilder()
              .with('chainId', Number(POLYGON_CHAIN_ID))
              .build(),
          ],
          SafeAllowance: [sepolia, polygon],
          SafeDelegate: registrationsFor([sepolia, polygon]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
        withSafeOnPolygon: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      const policies = body as Array<{
        safe: { chainId: string; address: string };
      }>;
      expect(policies.map((item) => item.safe)).toStrictEqual([
        { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
        { chainId: POLYGON_CHAIN_ID, address: polygonSafeAddress },
      ]);
      // one read for both Safes, on both chains
      expect(networkService.post).toHaveBeenCalledTimes(1);
    });

    it('should narrow the read to the requested safes', async () => {
      mockUpstream();
      const allowance = anAllowance().build();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
        withSafeOnPolygon: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({
          types: policyTypes,
          safes: `${SEPOLIA_CHAIN_ID}:${safeAddress}`,
        })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toHaveLength(1);
    });

    it('should reject a safe outside the space', async () => {
      mockUpstream();
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({
          types: policyTypes,
          safes: `${SEPOLIA_CHAIN_ID}:${getAddress(faker.finance.ethereumAddress())}`,
        })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return an empty page for a space with no safes', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: false,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should return the spending limit of a safe in the space', async () => {
      const windowStart = anOpenWindowStart();
      const allowance = anAllowance()
        .with('lastResetMin', String(windowStart))
        .build();
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toStrictEqual([
        {
          type: PolicyType.SpendingLimit,
          enforcement: { via: 'module', moduleAddress: allowanceModule },
          enabled: true,
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          data: {
            module: allowanceModule,
            spenders: [
              {
                spender: getAddress(allowance.delegate),
                isActive: true,
                allowances: [
                  {
                    tokenAddress: getAddress(allowance.token),
                    // `mockUpstream()` here mocks no token, so the lookup
                    // fails and this allowance's metadata is null.
                    tokenMetadata: null,
                    amount: '1000',
                    spent: '250',
                    resetPeriodMinutes: DAY_IN_MINUTES,
                    resetsAtMinute: windowStart + DAY_IN_MINUTES,
                    resetBoundaryIsExact: true,
                    isDelegateActive: true,
                    createdAt: Number(allowance.createdAt),
                    updatedAt: Number(allowance.updatedAt),
                  },
                ],
              },
            ],
          },
        },
      ]);
    });

    it('should report the proposers of a safe', async () => {
      const proposer = delegateBuilder()
        .with('safe', safeAddress)
        .with('delegator', owner.address)
        .build();
      mockUpstream({ delegates: [proposer] });
      mockIndexer(rawPolicyIndexerResponse({}));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toStrictEqual([
        {
          type: PolicyType.Proposer,
          enforcement: { via: 'offchain', source: 'delegates' },
          enabled: true,
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          data: {
            proposers: [
              {
                proposer: proposer.delegate,
                delegatedBy: [
                  { delegator: proposer.delegator, label: proposer.label },
                ],
              },
            ],
          },
        },
      ]);
    });

    it('should report no proposer policy for a safe with no delegates', async () => {
      mockUpstream({ delegates: [] });
      mockIndexer(rawPolicyIndexerResponse({}));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should omit the proposer policy for a safe whose delegates api is unavailable', async () => {
      // Tolerate partial failure: a Safe whose proposers could not be read
      // is skipped rather than failing the whole request.
      mockUpstream({ delegatesUnavailable: true });
      mockIndexer(rawPolicyIndexerResponse({}));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should report a reset ahead of now', async () => {
      const windowStart = anOpenWindowStart();
      const allowance = anAllowance()
        .with('lastResetMin', String(windowStart - 30 * DAY_IN_MINUTES))
        .build();
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body[0].data.spenders[0].allowances[0].resetsAtMinute).toBe(
        windowStart + DAY_IN_MINUTES,
      );
    });

    it('should return a guard-enforced token allowlist', async () => {
      const token = getAddress(faker.finance.ethereumAddress());
      const recipient = getAddress(faker.finance.ethereumAddress());
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', safePolicyGuard)
        .with('target', token)
        .with('selector', '0xa9059cbb')
        .with('kind', 'ERC20_TRANSFER')
        .with('state', {
          recipients: [{ account: recipient, permission: 'ALWAYS' }],
        })
        .build();
      mockUpstream();
      mockIndexer(rawPolicyIndexerResponse({ GuardPolicyBinding: [binding] }));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toMatchObject([
        {
          type: PolicyType.Erc20Transfer,
          enforcement: {
            via: 'guard',
            guards: {
              transactionGuard: {
                policyContract: getAddress(binding.policy),
                safePolicyGuard,
              },
            },
          },
          enabled: true,
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          data: {
            tokenAddress: token,
            recipients: [{ account: recipient, permission: 'ALWAYS' }],
          },
        },
      ]);
    });

    it('should report a guard policy enforced by the module guard slot alone', async () => {
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', safePolicyGuard)
        .with('kind', 'ALLOW')
        .with('state', null)
        .build();
      mockUpstream({ guard: zeroAddress, moduleGuard: safePolicyGuard });
      mockIndexer(rawPolicyIndexerResponse({ GuardPolicyBinding: [binding] }));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toStrictEqual([
        expect.objectContaining({
          type: PolicyType.Allow,
          enforcement: {
            via: 'guard',
            guards: {
              moduleGuard: {
                policyContract: getAddress(binding.policy),
                safePolicyGuard,
              },
            },
            access: {
              target: getAddress(binding.target),
              selector: binding.selector,
              operation: binding.operation,
            },
          },
          enabled: true,
        }),
      ]);
    });

    it('should report a guard policy as unenforced when another guard is set', async () => {
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', getAddress(faker.finance.ethereumAddress()))
        .with('kind', 'ALLOW')
        .with('state', null)
        .build();
      mockUpstream();
      mockIndexer(rawPolicyIndexerResponse({ GuardPolicyBinding: [binding] }));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toMatchObject([
        { type: PolicyType.Allow, enabled: false, data: {} },
      ]);
    });

    it('should report module and guard policies in one list', async () => {
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [anAllowance().build()],
          GuardPolicyBinding: [
            rawIndexerGuardEnforcedPolicyBuilder()
              .with('chainId', Number(SEPOLIA_CHAIN_ID))
              .with('safe', safeAddress)
              .with('guard', safePolicyGuard)
              .with('kind', 'ALLOW')
              .with('state', null)
              .build(),
          ],
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      const policies = body as Array<{ type: string }>;
      expect(policies.map((item) => item.type)).toStrictEqual([
        PolicyType.SpendingLimit,
        PolicyType.Allow,
      ]);
    });

    it('should report the access of a guard policy only', async () => {
      const binding = rawIndexerGuardEnforcedPolicyBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', safePolicyGuard)
        .with('kind', 'ALLOW')
        .with('state', null)
        .build();
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [anAllowance().build()],
          GuardPolicyBinding: [binding],
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      const [spendingLimit, allow] = body as Array<{
        enforcement: Record<string, unknown>;
      }>;
      expect(spendingLimit.enforcement).toStrictEqual({
        via: 'module',
        moduleAddress: allowanceModule,
      });
      expect(allow.enforcement.access).toStrictEqual({
        target: getAddress(binding.target),
        selector: binding.selector,
        operation: binding.operation,
      });
    });

    it('should report a limit as unenforced when the module is not enabled', async () => {
      mockUpstream({ modules: [] });
      const allowance = anAllowance().build();
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toMatchObject([{ enabled: false }]);
    });

    it('should return an empty page for a safe with no policies', async () => {
      mockUpstream();
      mockIndexer(
        rawPolicyIndexerResponse({
          _meta: [
            rawIndexerMetaBuilder()
              .with('chainId', Number(SEPOLIA_CHAIN_ID))
              .build(),
          ],
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should fail when the indexer is unavailable', async () => {
      mockUpstream();
      networkService.post.mockRejectedValue(new Error('ECONNREFUSED'));
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(503);
    });

    it('should return 400 for an invalid space identifier', async () => {
      const { accessToken } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .get('/v1/spaces/not-a-uuid/policies/active')
        .query({ types: policyTypes })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(400);
    });

    it('should return 403 without authentication', async () => {
      const { spaceId } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .expect(403);
    });

    it('should return 422 for a malformed safes filter', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: policyTypes, safes: 'not-a-safe' })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should narrow the read to the requested policy types', async () => {
      const proposer = delegateBuilder()
        .with('safe', safeAddress)
        .with('delegator', owner.address)
        .build();
      const allowance = anAllowance().build();
      mockUpstream({ delegates: [proposer] });
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: PolicyType.Proposer })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(
        (body as Array<{ type: string }>).map((policy) => policy.type),
      ).toStrictEqual([PolicyType.Proposer]);
      // The indexer feeds spending limits only, so it is never asked.
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should report both types when both are requested', async () => {
      const proposer = delegateBuilder()
        .with('safe', safeAddress)
        .with('delegator', owner.address)
        .build();
      const allowance = anAllowance().build();
      mockUpstream({ delegates: [proposer] });
      mockIndexer(
        rawPolicyIndexerResponse({
          SafeAllowance: [allowance],
          SafeDelegate: registrationsFor([allowance]),
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({
          types: `${PolicyType.SpendingLimit},${PolicyType.Proposer}`,
        })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(
        new Set((body as Array<{ type: string }>).map((policy) => policy.type)),
      ).toStrictEqual(new Set([PolicyType.SpendingLimit, PolicyType.Proposer]));
    });

    it('should return an empty page for a type nothing reports yet', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: PolicyType.Recovery })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should return 422 for an unknown policy type', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: 'not-a-policy-type' })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return 422 when no policy types are asked for', async () => {
      // There is no unfiltered read: omitting `types` is a malformed request
      // rather than a request for every type.
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return 422 for an empty policy type filter', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/active`)
        .query({ types: '' })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    describe('token metadata', () => {
      it("should attach the token's metadata to an ERC20 spending-limit allowance", async () => {
        const token = erc20TokenBuilder().build();
        const allowance = anAllowance().with('token', token.address).build();
        mockUpstream({ tokens: [token] });
        mockIndexer(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance],
            SafeDelegate: registrationsFor([allowance]),
          }),
        );
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });

        const { body } = await request(app.getHttpServer())
          .get(`/v1/spaces/${spaceId}/policies/active`)
          .query({ types: policyTypes })
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(200);

        expect(
          body[0].data.spenders[0].allowances[0].tokenMetadata,
        ).toStrictEqual(token);
      });

      it("should attach the token's metadata to an ERC20 transfer allowlist", async () => {
        const token = erc20TokenBuilder().build();
        const binding = rawIndexerGuardEnforcedPolicyBuilder()
          .with('chainId', Number(SEPOLIA_CHAIN_ID))
          .with('safe', safeAddress)
          .with('guard', safePolicyGuard)
          .with('target', token.address)
          .with('kind', 'ERC20_TRANSFER')
          .with('state', { recipients: [] })
          .build();
        mockUpstream({ tokens: [token] });
        mockIndexer(
          rawPolicyIndexerResponse({ GuardPolicyBinding: [binding] }),
        );
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });

        const { body } = await request(app.getHttpServer())
          .get(`/v1/spaces/${spaceId}/policies/active`)
          .query({ types: policyTypes })
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(200);

        expect(body[0].data.tokenMetadata).toStrictEqual(token);
      });

      it("should attach the chain's native currency to a native-currency spending-limit allowance", async () => {
        const allowance = anAllowance().with('token', zeroAddress).build();
        mockUpstream();
        mockIndexer(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance],
            SafeDelegate: registrationsFor([allowance]),
          }),
        );
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });

        const { body } = await request(app.getHttpServer())
          .get(`/v1/spaces/${spaceId}/policies/active`)
          .query({ types: policyTypes })
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(200);

        expect(
          body[0].data.spenders[0].allowances[0].tokenMetadata,
        ).toStrictEqual({
          type: 'NATIVE_TOKEN',
          address: zeroAddress,
          name: chain.nativeCurrency.name,
          symbol: chain.nativeCurrency.symbol,
          decimals: chain.nativeCurrency.decimals,
          logoUri: chain.nativeCurrency.logoUri,
          trusted: true,
        });
      });

      it('should return the allowance with a null token when the transaction service does not know it, without failing the request', async () => {
        const allowance = anAllowance().build();
        mockUpstream({ tokenNotFoundAddresses: [allowance.token] });
        mockIndexer(
          rawPolicyIndexerResponse({
            SafeAllowance: [allowance],
            SafeDelegate: registrationsFor([allowance]),
          }),
        );
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });

        const { body } = await request(app.getHttpServer())
          .get(`/v1/spaces/${spaceId}/policies/active`)
          .query({ types: policyTypes })
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(200);

        expect(body[0].data.spenders[0].allowances[0].tokenMetadata).toBeNull();
      });
    });
  });

  describe('GET /v1/spaces/:spaceId/policies/pending', () => {
    it('should detect a spending-limit change queued for a safe in the space', async () => {
      const addDelegate = addDelegateEncoder();
      const addDelegateArgs = addDelegate.build();
      const transaction = multisigTransactionBuilder()
        .with('to', SEPOLIA_ALLOWANCE_MODULE)
        .with('operation', Operation.CALL)
        .with('data', addDelegate.encode())
        .build();
      mockUpstream({ queuedTransactions: [transaction] });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: PolicyType.SpendingLimit })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toEqual([
        expect.objectContaining({
          kind: 'queued-transaction',
          type: PolicyType.SpendingLimit,
          safeTxHash: transaction.safeTxHash,
          data: {
            module: SEPOLIA_ALLOWANCE_MODULE,
            changes: [
              {
                kind: 'add-delegate',
                delegate: addDelegateArgs.delegate,
              },
            ],
          },
        }),
      ]);
    });

    it("should attach the token's metadata to a decoded setAllowance change", async () => {
      const token = erc20TokenBuilder().build();
      const setAllowance = setAllowanceEncoder().with('token', token.address);
      const transaction = multisigTransactionBuilder()
        .with('to', SEPOLIA_ALLOWANCE_MODULE)
        .with('operation', Operation.CALL)
        .with('data', setAllowance.encode())
        .build();
      mockUpstream({ queuedTransactions: [transaction], tokens: [token] });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: PolicyType.SpendingLimit })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(body).toEqual([
        expect.objectContaining({
          data: expect.objectContaining({
            changes: [expect.objectContaining({ tokenMetadata: token })],
          }),
        }),
      ]);
    });

    it('should return an empty page for a safe with an empty queue', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: PolicyType.SpendingLimit })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should return nothing for a policy type with no pending detection', async () => {
      const addDelegate = addDelegateEncoder();
      const transaction = multisigTransactionBuilder()
        .with('to', SEPOLIA_ALLOWANCE_MODULE)
        .with('operation', Operation.CALL)
        .with('data', addDelegate.encode())
        .build();
      mockUpstream({ queuedTransactions: [transaction] });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: PolicyType.Proposer })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([]);
    });

    it('should return 422 for an unknown policy type', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: 'not-a-policy-type' })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return 403 without authentication', async () => {
      const { spaceId } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: PolicyType.SpendingLimit })
        .expect(403);
    });
  });

  describe('POST /v1/spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies/requests', () => {
    function requestsUrl(spaceId: string): string {
      return `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests`;
    }

    it('should store the configurations of a root an owner requested', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await payload({ safe });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201)
        .expect({ root });
    });

    it('should reject a space whose plan does not grant policies, without storing anything', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
        withPolicies: false,
      });
      const { body } = await payload({ safe });
      const create = vi.spyOn(
        app.get<ISafePolicyGuardConfigurationRequestsRepository>(
          ISafePolicyGuardConfigurationRequestsRepository,
        ),
        'create',
      );
      networkService.get.mockClear();
      networkService.post.mockClear();

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(402)
        .expect({
          code: 'FEATURE_NOT_GRANTED',
          message: "Feature 'policies' is not available on the current plan.",
          feature: 'policies',
        });
      expect(create).not.toHaveBeenCalled();
      expect(networkService.get).not.toHaveBeenCalled();
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should check the plan before the payload: an unknown policy contract on a space without policies gets 402, not 422', async () => {
      mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
        withPolicies: false,
      });
      const policy = getAddress(faker.finance.ethereumAddress());

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(unverifiedBody(policy))
        .expect(402)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            code: 'FEATURE_NOT_GRANTED',
            feature: 'policies',
          }),
        );
    });

    it('should reject a root stored under the plan once the plan no longer grants policies', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId, id } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { body } = await payload({ safe });
      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201);
      await dropPlan(id);

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(402);
    });

    it('should still serve a request stored under the plan once the plan no longer grants policies', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId, id } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await payload({ safe });
      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201);
      await dropPlan(id);

      const { body: pending } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: Object.values(PolicyType).join(',') })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);
      expect(
        (pending as Array<Record<string, unknown>>).map((item) => item.root),
      ).toContain(root);
    });

    it('should refuse a request once the Space stores the maximum', async () => {
      const queuedTransactions: Array<MultisigTransaction> = [];
      const safe = mockUpstream({
        guard: knownSafePolicyGuard,
        queuedTransactions,
      });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      for (
        let stored = 0;
        stored < MAX_CONFIGURATION_REQUESTS_PER_SPACE;
        stored++
      ) {
        const { transaction, body } = await payload({ safe });
        queuedTransactions.push(transaction);
        await request(app.getHttpServer())
          .post(requestsUrl(spaceId))
          .set('Cookie', [`access_token=${accessToken}`])
          .send(body)
          .expect(201);
      }
      const { body } = await payload({ safe });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(400)
        .expect(({ body }) =>
          expect(body.message).toBe(
            `This Workspace only allows a maximum of ${MAX_CONFIGURATION_REQUESTS_PER_SPACE} stored policy configuration requests.`,
          ),
        );
    });

    it('should accept the same transaction and root twice', async () => {
      // Idempotent per Space, Safe, transaction and root, so a client retry is free.
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { body } = await payload({ safe });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201);
      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201);
    });

    it('should store the configurations of an executed request while its root is pending on the policy guard', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await payload({ safe, isExecuted: true });
      mockIndexer(
        rawPolicyIndexerResponse({
          ConfigurationRoot: [
            rawIndexerConfigurationRootBuilder()
              .with('chainId', Number(SEPOLIA_CHAIN_ID))
              .with('safe', safeAddress)
              .with('guard', knownSafePolicyGuard)
              .with('root', root)
              .with('status', 'PENDING')
              .build(),
          ],
        }),
      );

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201)
        .expect({ root });
    });

    it('should reject configurations whose root the transaction does not request, without storing them', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { body } = await payload({
        safe,
        requestedRoot: configurationRoot([
          policyConfigurationBuilder().build(),
        ]),
      });
      const create = vi.spyOn(
        app.get<ISafePolicyGuardConfigurationRequestsRepository>(
          ISafePolicyGuardConfigurationRequestsRepository,
        ),
        'create',
      );

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(422)
        .expect({
          statusCode: 422,
          message:
            'The Safe transaction does not request the configuration root',
          code: 'NOT_REQUEST_CONFIGURATION',
        });
      expect(create).not.toHaveBeenCalled();
    });

    it('should reject a transaction neither the Safe Queue Service nor the Transaction Service holds', async () => {
      mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const body = unverifiedBody();
      const fallback = networkService.get.getMockImplementation();
      networkService.get.mockImplementation((args) =>
        args.url ===
          `${queueBaseUri}/api/v1/multisig-transactions/${body.safeTxHash}` ||
        args.url ===
          `${txServiceUrl}/api/v2/multisig-transactions/${body.safeTxHash}/`
          ? Promise.reject(
              new NetworkResponseError(new URL(args.url), {
                status: 404,
              } as Response),
            )
          : fallback!(args),
      );

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(422)
        .expect({
          statusCode: 422,
          message: 'The Safe transaction is unknown for this Safe',
          code: 'TRANSACTION_UNKNOWN',
        });
    });

    it('should reject an executed request whose root is not pending on the policy guard, with a code to retry on', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { body } = await payload({ safe, isExecuted: true });
      mockIndexer(rawPolicyIndexerResponse());

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(422)
        .expect({
          statusCode: 422,
          message:
            'The configuration root is not pending on the policy guard: it was never requested, or is already applied, invalidated or expired',
          code: 'ROOT_NOT_PENDING',
        });
    });

    it('should store the removal of a policy', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await payload({ safe, policy: zeroAddress });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(body)
        .expect(201)
        .expect({ root });
    });

    it('should reject an unknown policy contract without storing it', async () => {
      mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const policy = getAddress(faker.finance.ethereumAddress());
      const create = vi.spyOn(
        app.get<ISafePolicyGuardConfigurationRequestsRepository>(
          ISafePolicyGuardConfigurationRequestsRepository,
        ),
        'create',
      );

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(unverifiedBody(policy))
        .expect(422)
        .expect(({ body }) =>
          expect(body).toEqual({
            statusCode: 422,
            message: `Unknown policy contract ${policy} on chain ${SEPOLIA_CHAIN_ID}`,
          }),
        );
      expect(create).not.toHaveBeenCalled();
    });

    it('should reject an empty configuration list', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ ...unverifiedBody(), configurations: [] })
        .expect(422);
    });

    it('should reject a body without a transaction', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { configurations } = unverifiedBody();

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ root: configurationRoot(configurations), configurations })
        .expect(422);
    });

    it('should return 403 for a safe that is not in the space', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: false,
      });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .set('Cookie', [`access_token=${accessToken}`])
        .send(unverifiedBody())
        .expect(403);
    });

    it('should return 403 without authentication', async () => {
      mockUpstream();
      const { spaceId } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .post(requestsUrl(spaceId))
        .send(unverifiedBody())
        .expect(403);
    });
  });

  describe('GET /v1/spaces/:spaceId/policies/requests/usage', () => {
    it('should report the stored requests of the space and the limit', async () => {
      const queuedTransactions: Array<MultisigTransaction> = [];
      const safe = mockUpstream({
        guard: knownSafePolicyGuard,
        queuedTransactions,
      });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const stored = await payload({ safe });
      queuedTransactions.push(stored.transaction);
      await request(app.getHttpServer())
        .post(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .send(stored.body)
        .expect(201);

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/requests/usage`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect({ stored: 1, limit: MAX_CONFIGURATION_REQUESTS_PER_SPACE });
    });

    it('should reject a caller who is not a member of the space', async () => {
      const { spaceId } = await createSpaceWithSafe({ withSafe: false });
      const { accessToken } = await createSpaceWithSafe({ withSafe: false });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/requests/usage`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403);
    });

    it('should reject a caller who is not signed in', async () => {
      const { spaceId } = await createSpaceWithSafe({ withSafe: false });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/requests/usage`)
        .expect(403);
    });
  });

  describe('GET /v1/spaces/:spaceId/policies/pending - guard policies', () => {
    const [guard] = getSafePolicyGuardDeployments(SEPOLIA_CHAIN_ID);
    const expiry = faker.number.int({ min: 3_600, max: 86_400 });
    // The queue reports the Safe's threshold as the confirmations required.
    const threshold = 2;

    /** A queued transaction with `confirmations` of {@link threshold} signatures. */
    function queued(args: {
      to: Address;
      data: `0x${string}`;
      confirmations: number;
      operation?: Operation;
    }): MultisigTransaction {
      return multisigTransactionBuilder()
        .with('to', args.to)
        .with('operation', args.operation ?? Operation.CALL)
        .with('data', args.data)
        .with(
          'confirmations',
          Array.from({ length: args.confirmations }, () =>
            confirmationBuilder().build(),
          ),
        )
        .build();
    }

    /** A configuration root of the Sepolia Safe on {@link guard}. */
    function aRoot(args: {
      configurations: Array<PolicyConfiguration>;
      readyAt: number;
      status?: string;
    }): ReturnType<
      ReturnType<typeof rawIndexerConfigurationRootBuilder>['build']
    > {
      return rawIndexerConfigurationRootBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', guard)
        .with('root', configurationRoot(args.configurations))
        .with('readyAt', String(args.readyAt))
        .with('expiresAt', String(args.readyAt + expiry))
        .with('status', args.status ?? 'PENDING')
        .build();
    }

    function nowInSeconds(): number {
      return Math.floor(Date.now() / 1_000);
    }

    async function getPending(args: {
      accessToken: string;
      spaceId: string;
      types: string;
      includeGuardInstallation?: boolean;
    }): Promise<Array<Record<string, unknown>>> {
      const query: Record<string, string> = { types: args.types };
      if (args.includeGuardInstallation !== undefined) {
        query.include_guard_installation = String(
          args.includeGuardInstallation,
        );
      }

      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${args.spaceId}/policies/pending`)
        .query(query)
        .set('Cookie', [`access_token=${args.accessToken}`])
        .expect(200);

      return body;
    }

    it('should report a queued guard installation batch', async () => {
      const batch = multiSendEncoder()
        .with(
          'transactions',
          multiSendTransactionsEncoder([
            {
              operation: Operation.CALL,
              to: safeAddress,
              value: BigInt(0),
              data: setGuardEncoder().with('guard', guard).encode(),
            },
            {
              operation: Operation.CALL,
              to: safeAddress,
              value: BigInt(0),
              data: setModuleGuardEncoder().with('moduleGuard', guard).encode(),
            },
          ]),
        )
        .encode();
      const transaction = queued({
        to: randomSepoliaMultiSendAddress(),
        operation: Operation.DELEGATE,
        data: batch,
        confirmations: 1,
      });
      mockUpstream({
        threshold,
        guard: zeroAddress,
        queuedTransactions: [transaction],
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: PolicyType.Cosigner,
        includeGuardInstallation: true,
      });

      expect(body).toEqual([
        {
          kind: 'guard-installation',
          status: 'in-signing',
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          changes: [
            { kind: 'set-guard', from: null, to: guard },
            { kind: 'set-module-guard', from: null, to: guard },
          ],
          transaction: expect.objectContaining({
            safeTxHash: transaction.safeTxHash,
            confirmations: 1,
            confirmationsRequired: threshold,
          }),
        },
      ]);
    });

    it('should not report a queued guard installation unless requested', async () => {
      const transaction = queued({
        to: safeAddress,
        data: setGuardEncoder().with('guard', guard).encode(),
        confirmations: 1,
      });
      mockUpstream({
        threshold,
        guard: zeroAddress,
        queuedTransactions: [transaction],
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: PolicyType.Cosigner,
      });

      expect(body).toEqual([]);
    });

    it('should reject an include_guard_installation value that is not a boolean', async () => {
      mockUpstream({ threshold });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({
          types: PolicyType.Cosigner,
          include_guard_installation: 'yes',
        })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should report a spending-limit change and a guard installation together, with token metadata on the spending-limit change only', async () => {
      const token = erc20TokenBuilder().build();
      const spendingLimit = queued({
        to: SEPOLIA_ALLOWANCE_MODULE,
        data: setAllowanceEncoder().with('token', token.address).encode(),
        confirmations: 1,
      });
      const installation = queued({
        to: safeAddress,
        data: setGuardEncoder().with('guard', guard).encode(),
        confirmations: 1,
      });
      mockUpstream({
        threshold,
        guard: zeroAddress,
        queuedTransactions: [spendingLimit, installation],
        tokens: [token],
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: `${PolicyType.SpendingLimit},${PolicyType.Cosigner}`,
        includeGuardInstallation: true,
      });

      expect(body).toEqual([
        expect.objectContaining({
          kind: 'queued-transaction',
          safeTxHash: spendingLimit.safeTxHash,
          data: expect.objectContaining({
            changes: [
              expect.objectContaining({
                kind: 'set-allowance',
                tokenMetadata: token,
              }),
            ],
          }),
        }),
        {
          kind: 'guard-installation',
          status: 'in-signing',
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          changes: [{ kind: 'set-guard', from: null, to: guard }],
          transaction: expect.objectContaining({
            safeTxHash: installation.safeTxHash,
          }),
        },
      ]);
    });

    it('should report a queued configureImmediately as immediate guard policies', async () => {
      const configureImmediately = configureImmediatelyEncoder();
      const transaction = queued({
        to: guard,
        data: configureImmediately.encode(),
        confirmations: 2,
      });
      mockUpstream({
        threshold,
        guard: zeroAddress,
        queuedTransactions: [transaction],
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: PolicyType.Cosigner,
      });

      expect(body).toEqual([
        {
          kind: 'immediate-guard-policies',
          status: 'ready',
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          guard,
          configurations: withNullTokenMetadata(
            configureImmediately.build().configurations,
          ),
          transaction: expect.objectContaining({
            safeTxHash: transaction.safeTxHash,
            confirmations: 2,
            confirmationsRequired: threshold,
          }),
        },
      ]);
    });

    it("should attach the token's metadata to an ERC20 transfer allowlist being configured", async () => {
      const [token, unknownToken] = [
        erc20TokenBuilder().build(),
        erc20TokenBuilder().build(),
      ];
      const [allowlist, unknownAllowlist] = [token, unknownToken].map(
        ({ address }) =>
          policyConfigurationBuilder()
            .with('target', address)
            .with('policy', ERC20_TRANSFER_POLICY)
            .build(),
      );
      const transaction = queued({
        to: guard,
        data: configureImmediatelyEncoder()
          .with('configurations', [allowlist, unknownAllowlist])
          .encode(),
        confirmations: 1,
      });
      mockUpstream({
        threshold,
        guard: zeroAddress,
        queuedTransactions: [transaction],
        tokens: [token],
        tokenNotFoundAddresses: [unknownToken.address],
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: PolicyType.Erc20Transfer,
      });

      expect(body).toEqual([
        expect.objectContaining({
          kind: 'immediate-guard-policies',
          configurations: [
            { ...allowlist, tokenMetadata: token },
            { ...unknownAllowlist, tokenMetadata: null },
          ],
        }),
      ]);
    });

    it('should report the status of on-chain and stored roots', async () => {
      const now = nowInSeconds();
      const toApply = [policyConfigurationBuilder().build()];
      const safe = mockUpstream({
        threshold,
        guard,
        queuedTransactions: [
          queued({
            to: guard,
            data: applyConfigurationEncoder()
              .with('configurations', toApply)
              .encode(),
            confirmations: 2,
          }),
        ],
      });
      const root = aRoot({ configurations: toApply, readyAt: now - 60 });
      const rootRequest = rawIndexerRootRequestBuilder(root).build();
      mockIndexer(
        rawPolicyIndexerResponse({
          ConfigurationRoot: [root],
          RootRequest: [rootRequest],
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const draft = await payload({ safe });
      await request(app.getHttpServer())
        .post(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .send(draft.body)
        .expect(201);

      const body = await getPending({
        accessToken,
        spaceId,
        types: Object.values(PolicyType).join(','),
      });

      const statuses = body
        .filter((item) => item.kind === 'delayed-guard-policies')
        .map((item) => ({
          root: item.root,
          status: item.status,
          requestedAt: item.requestedAt,
        }));
      expect(statuses).toEqual(
        expect.arrayContaining([
          {
            root: configurationRoot(toApply),
            status: 'application-ready',
            requestedAt: Number(rootRequest.blockTimestamp),
          },
          { root: draft.root, status: 'draft', requestedAt: null },
        ]),
      );
      expect(statuses).toHaveLength(2);
    });

    it('should report a queued invalidateRoot as a cancellation next to the change', async () => {
      const readyAt =
        nowInSeconds() + faker.number.int({ min: 1, max: expiry });
      const configurations = [policyConfigurationBuilder().build()];
      const cancel = queued({
        to: guard,
        data: invalidateRootEncoder()
          .with('configureRoot', configurationRoot(configurations))
          .encode(),
        confirmations: 1,
      });
      mockUpstream({ threshold, guard, queuedTransactions: [cancel] });
      mockIndexer(
        rawPolicyIndexerResponse({
          ConfigurationRoot: [aRoot({ configurations, readyAt })],
        }),
      );
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      const body = await getPending({
        accessToken,
        spaceId,
        types: Object.values(PolicyType).join(','),
      });

      expect(body).toStrictEqual([
        expect.objectContaining({
          kind: 'delayed-guard-policies',
          root: configurationRoot(configurations),
          status: 'pending-application',
          readyAt,
          expiresAt: readyAt + expiry,
          transaction: null,
        }),
        {
          kind: 'guard-policies-cancellation',
          status: 'in-signing',
          safe: { chainId: SEPOLIA_CHAIN_ID, address: safeAddress },
          guard,
          root: configurationRoot(configurations),
          transaction: expect.objectContaining({
            safeTxHash: cancel.safeTxHash,
          }),
        },
      ]);
    });
  });

  describe('GET /v1/spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies/requests/:root', () => {
    function requestUrl(spaceId: string, root: string): string {
      return `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${root}`;
    }

    /** Stores a request for `safeAddress` in the space. */
    async function storeRequest(args: {
      accessToken: string;
      spaceId: string;
      safe: Safe;
    }): Promise<Awaited<ReturnType<typeof payload>>> {
      const stored = await payload({ safe: args.safe });
      await request(app.getHttpServer())
        .post(
          `/v1/spaces/${args.spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests`,
        )
        .set('Cookie', [`access_token=${args.accessToken}`])
        .send(stored.body)
        .expect(201);
      return stored;
    }

    function anUnstoredRoot(): Hex {
      return configurationRoot(unverifiedBody().configurations);
    }

    it('should return the configurations stored behind a root, in any casing of it', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await storeRequest({ accessToken, spaceId, safe });
      const expected = { root, configurations: body.configurations };

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, root))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect(expected);
      await request(app.getHttpServer())
        .get(requestUrl(spaceId, `0x${root.slice(2).toUpperCase()}`))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect(expected);
    });

    it('should serve the read from the store alone, changing nothing', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root } = await storeRequest({ accessToken, spaceId, safe });
      const repository =
        app.get<ISafePolicyGuardConfigurationRequestsRepository>(
          ISafePolicyGuardConfigurationRequestsRepository,
        );
      const create = vi.spyOn(repository, 'create');
      const remove = vi.spyOn(repository, 'delete');
      networkService.get.mockClear();
      networkService.post.mockClear();

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, root))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);
      // Still stored: a second read answers the same.
      await request(app.getHttpServer())
        .get(requestUrl(spaceId, root))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);
      expect(create).not.toHaveBeenCalled();
      expect(remove).not.toHaveBeenCalled();
      expect(networkService.get).not.toHaveBeenCalled();
      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('should still serve a request stored under the plan once the plan no longer grants policies', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId, id } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root, body } = await storeRequest({ accessToken, spaceId, safe });
      await dropPlan(id);

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, root))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect({ root, configurations: body.configurations });
    });

    it('should return 404 for a root that is not stored', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, anUnstoredRoot()))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'No configuration request is stored for this root',
        });
    });

    it('should not serve a root another space stores for the same Safe', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const owning = await createSpaceWithSafe({ withSafe: true });
      const other = await createSpaceWithSafe({ withSafe: true });
      const { root } = await storeRequest({ ...owning, safe });

      await request(app.getHttpServer())
        .get(requestUrl(other.spaceId, root))
        .set('Cookie', [`access_token=${other.accessToken}`])
        .expect(404);
    });

    it('should return 403 for a caller who is not a member of the space', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const owning = await createSpaceWithSafe({ withSafe: true });
      const outsider = await createSpaceWithSafe({ withSafe: true });
      const { root } = await storeRequest({ ...owning, safe });

      await request(app.getHttpServer())
        .get(requestUrl(owning.spaceId, root))
        .set('Cookie', [`access_token=${outsider.accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'User is not a member of this workspace',
        });
    });

    it('should return 403 for a safe that is not in the space', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: false,
      });

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, anUnstoredRoot()))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Safe is not in this workspace',
        });
    });

    it('should return 403 without authentication', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const { root } = await storeRequest({ accessToken, spaceId, safe });

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, root))
        .expect(403);
    });

    it('should return 422 for a root that is not 32 bytes', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .get(requestUrl(spaceId, '0x1234'))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return 400 for an invalid space identifier', async () => {
      mockUpstream();
      const { accessToken } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .get(requestUrl('not-a-uuid', anUnstoredRoot()))
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(400);
    });
  });

  describe('DELETE /v1/spaces/:spaceId/chains/:chainId/safes/:safeAddress/policies/requests/:root', () => {
    /** Stores a request for `safeAddress` and returns its root. */
    async function storeRequest(args: {
      accessToken: string;
      spaceId: string;
      safe: Safe;
      stored?: Awaited<ReturnType<typeof payload>>;
    }): Promise<`0x${string}`> {
      const stored = args.stored ?? (await payload({ safe: args.safe }));
      await request(app.getHttpServer())
        .post(
          `/v1/spaces/${args.spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests`,
        )
        .set('Cookie', [`access_token=${args.accessToken}`])
        .send(stored.body)
        .expect(201);
      return stored.root;
    }

    /** The roots the pending API reports as `draft`. */
    async function draftRoots(args: {
      accessToken: string;
      spaceId: string;
    }): Promise<Array<unknown>> {
      const { body } = await request(app.getHttpServer())
        .get(`/v1/spaces/${args.spaceId}/policies/pending`)
        .query({ types: Object.values(PolicyType).join(',') })
        .set('Cookie', [`access_token=${args.accessToken}`])
        .expect(200);
      return (body as Array<Record<string, unknown>>)
        .filter((item) => item.status === 'draft')
        .map((item) => item.root);
    }

    /** The Sepolia Safe's root on the known guard, its window closing `expiresIn` seconds from now. */
    function anOnChainRoot(args: {
      root: Hex;
      status: string;
      expiresIn: number;
    }): ReturnType<
      ReturnType<typeof rawIndexerConfigurationRootBuilder>['build']
    > {
      const now = Math.floor(Date.now() / 1_000);
      return rawIndexerConfigurationRootBuilder()
        .with('chainId', Number(SEPOLIA_CHAIN_ID))
        .with('safe', safeAddress)
        .with('guard', knownSafePolicyGuard)
        .with('root', args.root)
        .with(
          'readyAt',
          String(now - faker.number.int({ min: 1, max: 86_400 })),
        )
        .with('expiresAt', String(now + args.expiresIn))
        .with('status', args.status)
        .build();
    }

    it('should delete a request whose transaction left the queue unexecuted, then report it as gone', async () => {
      const safe = mockUpstream({ guard: knownSafePolicyGuard });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const root = await storeRequest({ accessToken, spaceId, safe });
      const url = `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/0x${root.slice(2).toUpperCase()}`;
      await expect(draftRoots({ accessToken, spaceId })).resolves.toEqual([
        root,
      ]);

      await request(app.getHttpServer())
        .delete(url)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(204);
      await expect(draftRoots({ accessToken, spaceId })).resolves.toEqual([]);
      await request(app.getHttpServer())
        .delete(url)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(404);
    });

    it('should refuse to delete a root requested by a queued transaction, keeping its configurations', async () => {
      const queuedTransactions: Array<MultisigTransaction> = [];
      const safe = mockUpstream({
        guard: knownSafePolicyGuard,
        queuedTransactions,
      });
      const stored = await payload({ safe });
      // The request is signed against the Safe the upstream mock serves.
      queuedTransactions.push(stored.transaction);
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const root = await storeRequest({ accessToken, spaceId, safe, stored });

      await request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${root}`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(409)
        .expect(({ body }) =>
          expect(body).toEqual(
            expect.objectContaining({
              statusCode: 409,
              message:
                "The configuration root is requested by a transaction in the Safe's queue: reject or replace it before discarding the configurations",
              code: 'ROOT_QUEUED',
            }),
          ),
        );
      const { body: pending } = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/policies/pending`)
        .query({ types: Object.values(PolicyType).join(',') })
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);
      expect(pending).toEqual([
        expect.objectContaining({
          root,
          status: 'configuration-in-signing',
          configurations: stored.body.configurations.map((configuration) => ({
            ...configuration,
            tokenMetadata: null,
          })),
        }),
      ]);
    });

    it('should refuse to delete a root requested by a transaction executed moments ago, before the indexer sees it', async () => {
      const executedTransactions: Array<MultisigTransaction> = [];
      const safe = mockUpstream({
        guard: knownSafePolicyGuard,
        executedTransactions,
      });
      mockIndexer(rawPolicyIndexerResponse());
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });
      const stored = await payload({ safe });
      const root = await storeRequest({ accessToken, spaceId, safe, stored });
      executedTransactions.push({
        ...stored.transaction,
        isExecuted: true,
        isSuccessful: true,
        executionDate: new Date(),
      });

      await request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${root}`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(409)
        .expect(({ body }) =>
          expect(body).toEqual(
            expect.objectContaining({
              statusCode: 409,
              message:
                'The configuration root is pending or applied on the policy guard, so its configurations cannot be discarded',
              code: 'ROOT_ON_CHAIN',
            }),
          ),
        );
    });

    it.each([
      [
        'pending inside its window',
        'PENDING',
        faker.number.int({ min: 60, max: 86_400 }),
      ],
      ['applied', 'APPLIED', -faker.number.int({ min: 1, max: 86_400 })],
    ])(
      'should refuse to delete a root %s on the policy guard',
      async (_, status, expiresIn) => {
        const safe = mockUpstream({ guard: knownSafePolicyGuard });
        mockIndexer(rawPolicyIndexerResponse());
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });
        const root = await storeRequest({ accessToken, spaceId, safe });
        mockIndexer(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [anOnChainRoot({ root, status, expiresIn })],
          }),
        );

        await request(app.getHttpServer())
          .delete(
            `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${root}`,
          )
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(409)
          .expect(({ body }) =>
            expect(body).toEqual(
              expect.objectContaining({
                statusCode: 409,
                message:
                  'The configuration root is pending or applied on the policy guard, so its configurations cannot be discarded',
                code: 'ROOT_ON_CHAIN',
              }),
            ),
          );
      },
    );

    it.each([
      [
        'pending past its window',
        'PENDING',
        -faker.number.int({ min: 1, max: 86_400 }),
      ],
      ['invalidated', 'INVALIDATED', faker.number.int({ min: 1, max: 86_400 })],
    ])(
      'should delete a root %s on the policy guard',
      async (_, status, expiresIn) => {
        const safe = mockUpstream({ guard: knownSafePolicyGuard });
        mockIndexer(rawPolicyIndexerResponse());
        const { accessToken, spaceId } = await createSpaceWithSafe({
          withSafe: true,
        });
        const root = await storeRequest({ accessToken, spaceId, safe });
        mockIndexer(
          rawPolicyIndexerResponse({
            ConfigurationRoot: [anOnChainRoot({ root, status, expiresIn })],
          }),
        );

        await request(app.getHttpServer())
          .delete(
            `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${root}`,
          )
          .set('Cookie', [`access_token=${accessToken}`])
          .expect(204);
      },
    );

    it('should return 422 for a root that is not 32 bytes', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: true,
      });

      await request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/0x1234`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(422);
    });

    it('should return 403 for a safe that is not in the space', async () => {
      mockUpstream();
      const { accessToken, spaceId } = await createSpaceWithSafe({
        withSafe: false,
      });

      await request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${configurationRoot(unverifiedBody().configurations)}`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403);
    });

    it('should return 403 without authentication', async () => {
      mockUpstream();
      const { spaceId } = await createSpaceWithSafe({ withSafe: true });

      await request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceId}/chains/${SEPOLIA_CHAIN_ID}/safes/${safeAddress}/policies/requests/${configurationRoot(unverifiedBody().configurations)}`,
        )
        .expect(403);
    });
  });
});
