// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import { HttpStatus } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import {
  addSafes as addSafesFixture,
  createSpaceForSigner as createSpaceForSignerFixture,
  grantEntitlements,
} from '#/__tests__/util/space-fixtures';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import {
  TEST_WRAPPED_INDEX_KEY,
  TestKmsModule,
} from '#/datasources/kms/__tests__/test.kms.module';
import { KmsModule } from '#/datasources/kms/kms.module';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { getSignature } from '#/domain/common/utils/__tests__/signatures.builder';
import { getSafeTxHash } from '#/domain/common/utils/safe';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { materializedSubscriptionBuilder } from '#/modules/entitlements/domain/entities/__tests__/materialized-subscription.builder';
import { EntitlementsService } from '#/modules/entitlements/routes/entitlements.service';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { safeQueueMultisigTransactionBuilder } from '#/modules/safe-queue/entities/__tests__/queue-multisig-transaction.builder';
import type { SafeQueueMultisigTransactionEntity } from '#/modules/safe-queue/entities/multisig-transaction.entity';
import { safeTxHashBuilder } from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
import { tokenBuilder } from '#/modules/tokens/domain/__tests__/token.builder';
import { WORKSPACE_NOTES_FLAG } from '#/modules/transactions/routes/constants';
import { proposeTransactionDtoBuilder } from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import type { ProposeTransactionDto } from '#/modules/transactions/routes/entities/propose-transaction.dto.entity';
import { rawify } from '#/validation/entities/raw.entity';

type Workspace = {
  adminAccessToken: string;
  spaceUuid: string;
  spaceId: number;
};

type Proposable = {
  chain: Chain;
  safe: Safe;
  proposal: ProposeTransactionDto;
  transaction: SafeQueueMultisigTransactionEntity;
};

/** A proposal of a single-owner Safe signed by its owner, and its queue entry. */
async function buildProposable(chain: Chain): Promise<Proposable> {
  const signer = privateKeyToAccount(generatePrivateKey());
  const safe = safeBuilder()
    .with('owners', [signer.address])
    .with('threshold', 1)
    .build();
  const proposalBuilder = proposeTransactionDtoBuilder()
    .with('nonce', safe.nonce.toString())
    .with('operation', Operation.CALL)
    .with('data', null)
    .with('origin', null)
    .with('nestedTransaction', null);
  const draft = proposalBuilder.build();
  const safeTxHash = getSafeTxHash({
    chainId: chain.chainId,
    safe,
    transaction: {
      ...draft,
      nonce: safe.nonce,
      safeTxGas: Number(draft.safeTxGas),
      baseGas: Number(draft.baseGas),
    },
  });
  const signature = await getSignature({
    signer,
    hash: safeTxHash,
    signatureType: SignatureType.Eoa,
  });
  const proposal = proposalBuilder
    .with('safeTxHash', safeTxHash)
    .with('sender', signer.address)
    .with('signature', signature)
    .build();
  const transaction = safeQueueMultisigTransactionBuilder()
    .with('safeTxHash', safeTxHash)
    .with('chainId', chain.chainId)
    .with('safe', safe.address)
    .with('nonce', safe.nonce)
    .with('proposer', signer.address)
    .with('to', draft.to)
    .with('value', draft.value)
    .with('data', draft.data)
    .with('operation', draft.operation)
    .with('safeTxGas', draft.safeTxGas)
    .with('baseGas', draft.baseGas)
    .with('gasPrice', draft.gasPrice)
    .with('gasToken', draft.gasToken)
    .with('refundReceiver', draft.refundReceiver)
    .with('txHash', null)
    .with('confirmations', [
      {
        owner: signer.address,
        signature,
        signatureType: SignatureType.Eoa,
        created: faker.date.recent(),
        modified: faker.date.recent(),
      },
    ])
    .build();
  return { chain, safe, proposal, transaction };
}

/**
 * The app caches chains by id across tests, and the builder's one-digit id
 * repeats within a file: a repeat would serve an earlier test's chain.
 */
function uniqueChain(
  features: Chain['features'] = [WORKSPACE_NOTES_FLAG],
): Chain {
  return chainBuilder()
    .with(
      'chainId',
      faker.string.numeric({ length: 12, allowLeadingZeros: false }),
    )
    .with('features', features)
    .build();
}

/** Where `IFeatureFlagService` reads a chain's Config Service flags. */
function chainFlagsUrl(app: INestApplication<Server>, chain: Chain): string {
  const configurationService = app.get<IConfigurationService>(
    IConfigurationService,
  );
  const baseUri = configurationService.getOrThrow<string>('safeConfig.baseUri');
  const serviceKey = configurationService.getOrThrow<string>(
    'safeConfig.cgwServiceKey',
  );
  return `${baseUri}/api/v2/chains/${serviceKey}/${chain.chainId}`;
}

/** Serves these chains' flags, and nothing else, to `IFeatureFlagService`. */
function serveChainFlags(args: {
  app: INestApplication<Server>;
  networkService: MockedObject<INetworkService>;
  chains: Array<Chain>;
}): void {
  args.networkService.get.mockImplementation(({ url }) => {
    const chain = args.chains.find((candidate) => {
      return url === chainFlagsUrl(args.app, candidate);
    });
    return chain
      ? Promise.resolve({ data: rawify(chain), status: 200 })
      : Promise.reject(new Error(`No matching rule for url: ${url}`));
  });
}

function lowerCase(hash: Hex): Hex {
  return hash.toLowerCase() as Hex;
}

/**
 * Run with field encryption off and on: KMS is doubled at the AWS boundary
 * (`TestKmsModule`), while the envelope encryption, the blind index and the
 * repository are real, so every lookup below also runs on ciphertext.
 */
describe.each([false, true])('Notes routes, encryption %s', (encryption) => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let entitlementsService: EntitlementsService;
  let networkService: MockedObject<INetworkService>;
  let safeConfigUrl: string;
  let queueBaseUri: string;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);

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
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
      encryption: {
        ...defaultConfiguration.encryption,
        enabled: encryption,
        indexKey: encryption ? TEST_WRAPPED_INDEX_KEY : undefined,
        kms: {
          ...defaultConfiguration.encryption.kms,
          keyId: encryption ? 'test-key' : undefined,
        },
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      cacheKeyPrefix: testDatabaseName,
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
        { originalModule: KmsModule, testModule: TestKmsModule },
      ],
    });

    jwtService = moduleFixture.get<IJwtService>(IJwtService);
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
    entitlementsService = moduleFixture.get(EntitlementsService);
    networkService = moduleFixture.get(NetworkService);
    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    queueBaseUri = configurationService.getOrThrow('safeQueueService.baseUri');

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app?.close();
    await testDbFactory.destroyTestDatabase(testDatabase);
  });

  beforeEach(() => {
    vi.resetAllMocks();
    networkService.get.mockImplementation(({ url }) =>
      Promise.reject(new Error(`No matching rule for url: ${url}`)),
    );
    networkService.post.mockImplementation(({ url }) =>
      Promise.reject(new Error(`No matching rule for url: ${url}`)),
    );
  });

  function proposeUrl(): string {
    return `${queueBaseUri}/api/v1/multisig-transactions`;
  }

  function notFound(url: string): NetworkResponseError {
    return new NetworkResponseError(
      new URL(url),
      new Response(null, { status: HttpStatus.NOT_FOUND }),
      { detail: faker.lorem.sentence() },
    );
  }

  /**
   * Serves the chain, the Safe and the queue service for these proposals. The
   * queue service holds a transaction once it is proposed and, as the real
   * one does, rejects a second proposal of the same safeTxHash. With
   * `rejectProposals` it rejects every proposal.
   */
  function mockUpstreams(args: {
    proposables: Array<Proposable>;
    rejectProposals?: boolean;
  }): void {
    const proposed = new Set<string>();
    const queued = (): Array<SafeQueueMultisigTransactionEntity> =>
      args.proposables
        .map(({ transaction }) => transaction)
        .filter(({ safeTxHash }) => proposed.has(safeTxHash));

    networkService.get.mockImplementation(({ url }) => {
      for (const { chain, safe, proposal, transaction } of args.proposables) {
        if (
          url === `${safeConfigUrl}/api/v1/chains/${chain.chainId}` ||
          url === chainFlagsUrl(app, chain)
        ) {
          return Promise.resolve({ data: rawify(chain), status: 200 });
        }
        if (
          url === `${chain.transactionService}/api/v1/safes/${safe.address}/`
        ) {
          return Promise.resolve({ data: rawify(safe), status: 200 });
        }
        if (
          url ===
          `${queueBaseUri}/api/v1/multisig-transactions/${transaction.safeTxHash}`
        ) {
          return proposed.has(transaction.safeTxHash)
            ? Promise.resolve({ data: rawify(transaction), status: 200 })
            : Promise.reject(notFound(url));
        }
        if (
          url ===
          `${chain.transactionService}/api/v1/tokens/${proposal.gasToken}/`
        ) {
          return Promise.resolve({
            data: rawify(
              tokenBuilder().with('address', proposal.gasToken).build(),
            ),
            status: 200,
          });
        }
      }
      if (
        url.startsWith(`${queueBaseUri}/api/v1/multisig-transactions/queue`)
      ) {
        return Promise.resolve({
          data: rawify(
            pageBuilder()
              .with('count', queued().length)
              .with('next', null)
              .with('previous', null)
              .with('results', queued())
              .build(),
          ),
          status: 200,
        });
      }
      return Promise.reject(new Error(`No matching rule for url: ${url}`));
    });
    networkService.post.mockImplementation(({ url, data }) => {
      if (url !== proposeUrl()) {
        return Promise.reject(new Error(`No matching rule for url: ${url}`));
      }
      // The queue service derives the safeTxHash; each proposable has its own Safe.
      const proposable = args.proposables.find(
        ({ safe }) => safe.address === (data as { safe?: string }).safe,
      );
      if (
        !proposable ||
        args.rejectProposals ||
        proposed.has(proposable.transaction.safeTxHash)
      ) {
        return Promise.reject(
          new NetworkResponseError(
            new URL(url),
            new Response(null, { status: HttpStatus.UNPROCESSABLE_ENTITY }),
            { detail: faker.lorem.sentence() },
          ),
        );
      }
      proposed.add(proposable.transaction.safeTxHash);
      return Promise.resolve({
        data: rawify(proposable.transaction),
        status: 201,
      });
    });
  }

  async function createWorkspace(): Promise<Workspace> {
    const { accessToken, spaceUuid, spaceId } =
      await createSpaceForSignerFixture({
        app,
        jwtService,
        postgresDatabaseService,
      });
    return { adminAccessToken: accessToken, spaceUuid, spaceId };
  }

  async function inviteMember(workspace: Workspace): Promise<{
    accessToken: string;
    name: string;
  }> {
    const name = nameBuilder();
    const authPayloadDto = siweAuthPayloadDtoBuilder().build();
    const response = await request(app.getHttpServer())
      .post(`/v1/spaces/${workspace.spaceUuid}/members/invite`)
      .set('Cookie', [`access_token=${workspace.adminAccessToken}`])
      .send({
        users: [
          { role: 'MEMBER', name, address: authPayloadDto.signer_address },
        ],
      })
      .expect(HttpStatus.CREATED);
    const accessToken = jwtService.sign(
      siweAuthPayloadDtoBuilder()
        .with('sub', response.body[0].userId.toString())
        .build(),
    );
    return { accessToken, name };
  }

  async function addActiveMember(workspace: Workspace): Promise<{
    accessToken: string;
    name: string;
  }> {
    const member = await inviteMember(workspace);
    await request(app.getHttpServer())
      .post(`/v1/spaces/${workspace.spaceUuid}/members/accept`)
      .set('Cookie', [`access_token=${member.accessToken}`])
      .send({ name: member.name })
      .expect(HttpStatus.CREATED);
    return member;
  }

  async function addSafe(
    workspace: Workspace,
    safe: Proposable,
  ): Promise<void> {
    const response = await addSafesFixture({
      app,
      spaceUuid: workspace.spaceUuid,
      accessToken: workspace.adminAccessToken,
      safes: [{ chainId: safe.chain.chainId, address: safe.safe.address }],
    });
    expect(response.status).toBe(HttpStatus.CREATED);
  }

  function subscriptionIdOf(workspace: Workspace): string {
    return `sub_${workspace.spaceUuid}`;
  }

  async function grantNotes(workspace: Workspace): Promise<void> {
    await grantEntitlements({
      entitlementsService,
      spaceId: workspace.spaceId,
      upstreamSubscriptionId: subscriptionIdOf(workspace),
      entitlements: [
        { featureKey: 'workspace_notes', quota: null },
        { featureKey: 'safe_seats', quota: 10 },
      ],
    });
  }

  async function dropPlan(workspace: Workspace): Promise<void> {
    await entitlementsService.materializeFromEvent({
      spaceId: workspace.spaceId,
      subscription: materializedSubscriptionBuilder()
        .with('upstreamSubscriptionId', subscriptionIdOf(workspace))
        .with('status', 'canceled')
        .with('entitlements', null)
        .build(),
      eventAt: new Date(),
    });
  }

  function propose(args: {
    workspace: Workspace;
    accessToken: string;
    proposable: Proposable;
    workspaceNote?: string;
  }): request.Test {
    const { chain, safe, proposal } = args.proposable;
    return request(app.getHttpServer())
      .post(
        `/v1/spaces/${args.workspace.spaceUuid}/transactions/${chain.chainId}/${safe.address}/propose`,
      )
      .set('Cookie', [`access_token=${args.accessToken}`])
      .send({ ...proposal, workspaceNote: args.workspaceNote });
  }

  function getNotes(args: {
    workspace: Workspace;
    accessToken: string;
    chainId: string;
    safeTxHashes: Array<string>;
  }): request.Test {
    return request(app.getHttpServer())
      .get(`/v1/spaces/${args.workspace.spaceUuid}/transactions/notes`)
      .query({
        chainId: args.chainId,
        safeTxHashes: args.safeTxHashes.join(','),
      })
      .set('Cookie', [`access_token=${args.accessToken}`]);
  }

  function deleteNote(args: {
    workspace: Workspace;
    accessToken: string;
    proposable: Proposable;
  }): request.Test {
    const { chain, transaction } = args.proposable;
    return request(app.getHttpServer())
      .delete(
        `/v1/spaces/${args.workspace.spaceUuid}/transactions/notes/${chain.chainId}/${transaction.safeTxHash}`,
      )
      .set('Cookie', [`access_token=${args.accessToken}`]);
  }

  function getQueued(args: {
    workspace: Workspace;
    accessToken: string;
  }): request.Test {
    return request(app.getHttpServer())
      .get(`/v1/spaces/${args.workspace.spaceUuid}/transactions/queued`)
      .set('Cookie', [`access_token=${args.accessToken}`]);
  }

  /**
   * A Workspace on the plan with one Safe, an active member, and a note the
   * member wrote with a proposal.
   */
  async function setUpNote(): Promise<{
    workspace: Workspace;
    member: { accessToken: string; name: string };
    proposable: Proposable;
    note: string;
  }> {
    const workspace = await createWorkspace();
    const member = await addActiveMember(workspace);
    const proposable = await buildProposable(uniqueChain());
    await addSafe(workspace, proposable);
    await grantNotes(workspace);
    mockUpstreams({ proposables: [proposable] });
    const note = faker.lorem.sentence();
    await propose({
      workspace,
      accessToken: member.accessToken,
      proposable,
      workspaceNote: note,
    }).expect(HttpStatus.OK);
    return { workspace, member, proposable, note };
  }

  describe('POST /v1/spaces/:spaceId/transactions/:chainId/:safeAddress/propose', () => {
    it('returns the transaction details with workspaceNote', async () => {
      const workspace = await createWorkspace();
      const member = await addActiveMember(workspace);
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable] });
      const note = faker.lorem.sentence();

      const response = await propose({
        workspace,
        accessToken: member.accessToken,
        proposable,
        workspaceNote: note,
      }).expect(HttpStatus.OK);

      expect(response.body).toMatchObject({
        safeAddress: proposable.safe.address,
        txId: `multisig_${proposable.safe.address}_${proposable.transaction.safeTxHash}`,
        workspaceNote: {
          chainId: proposable.chain.chainId,
          safeTxHash: lowerCase(proposable.transaction.safeTxHash),
          hidden: false,
          text: note,
          author: member.name,
          isMine: true,
        },
      });
      // The note never travels upstream.
      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({
          url: proposeUrl(),
          data: expect.not.objectContaining({
            workspaceNote: expect.anything(),
          }),
        }),
      );
    });

    it('proposes without a note on a chain without the WORKSPACE_NOTES flag', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain([]));
      await addSafe(workspace, proposable);
      mockUpstreams({ proposables: [proposable] });

      const response = await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
      }).expect(HttpStatus.OK);

      expect(response.body).toMatchObject({
        safeAddress: proposable.safe.address,
        workspaceNote: null,
      });
      expect(networkService.post).toHaveBeenCalledWith(
        expect.objectContaining({ url: proposeUrl() }),
      );
    });

    it('returns 403 for a Safe not in the Workspace, and the queue service is not called', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable] });

      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      }).expect(HttpStatus.FORBIDDEN);

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('returns 402 with a note but without the plan, and the queue service is not called', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      mockUpstreams({ proposables: [proposable] });

      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      }).expect(HttpStatus.PAYMENT_REQUIRED);

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('returns 409 when the transaction already has a note, and the queue service is not called again', async () => {
      const { workspace, proposable } = await setUpNote();
      networkService.post.mockClear();

      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      }).expect(HttpStatus.CONFLICT);

      expect(networkService.post).not.toHaveBeenCalled();
    });

    it('returns 409 for a note on a transaction proposed earlier without one, and the queue service is not called again', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable] });
      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
      }).expect(HttpStatus.OK);
      networkService.post.mockClear();

      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      })
        .expect(HttpStatus.CONFLICT)
        .expect(({ body }) =>
          expect(body.message).toBe(
            'A Workspace note can only be written when its transaction is proposed',
          ),
        );

      expect(networkService.post).not.toHaveBeenCalled();
      await getNotes({
        workspace,
        accessToken: workspace.adminAccessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect({ notes: [] });
    });

    it('saves no note when the queue service rejects the proposal', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable], rejectProposals: true });

      const response = await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      });

      expect(response.status).toBe(HttpStatus.UNPROCESSABLE_ENTITY);
      await getNotes({
        workspace,
        accessToken: workspace.adminAccessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect({ notes: [] });
    });

    it("returns 422 for a signature that is not the sender's, saving no note and not calling the queue service", async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable] });
      const forged: Proposable = {
        ...proposable,
        proposal: {
          ...proposable.proposal,
          signature: await getSignature({
            signer: privateKeyToAccount(generatePrivateKey()),
            hash: proposable.proposal.safeTxHash,
            signatureType: SignatureType.Eoa,
          }),
        },
      };

      await propose({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable: forged,
        workspaceNote: faker.lorem.sentence(),
      })
        .expect(HttpStatus.UNPROCESSABLE_ENTITY)
        .expect(({ body }) => expect(body.message).toBe('Invalid signature'));

      expect(networkService.post).not.toHaveBeenCalled();
      await getNotes({
        workspace,
        accessToken: workspace.adminAccessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect({ notes: [] });
    });
  });

  describe('GET /v1/spaces/:spaceId/transactions/notes', () => {
    it('returns the note to another active member, with isMine false and the author’s member name', async () => {
      const { workspace, member, proposable, note } = await setUpNote();

      await getNotes({
        workspace,
        accessToken: workspace.adminAccessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect(({ body }) =>
          expect(body).toStrictEqual({
            notes: [
              {
                chainId: proposable.chain.chainId,
                safeTxHash: lowerCase(proposable.transaction.safeTxHash),
                hidden: false,
                text: note,
                author: member.name,
                createdAt: expect.any(String),
                isMine: false,
              },
            ],
          }),
        );
    });

    it('returns 403 to an invited member who has not accepted', async () => {
      const { workspace, proposable } = await setUpNote();
      const invited = await inviteMember(workspace);

      await getNotes({
        workspace,
        accessToken: invited.accessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      }).expect(HttpStatus.FORBIDDEN);
    });

    it('drops a note while its Safe is out of the Workspace, and returns it once the Safe is re-added', async () => {
      const { workspace, proposable, note } = await setUpNote();
      const lookup = (): request.Test =>
        getNotes({
          workspace,
          accessToken: workspace.adminAccessToken,
          chainId: proposable.chain.chainId,
          safeTxHashes: [proposable.transaction.safeTxHash],
        });

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${workspace.spaceUuid}/safes`)
        .set('Cookie', [`access_token=${workspace.adminAccessToken}`])
        .send({
          safes: [
            {
              chainId: proposable.chain.chainId,
              address: proposable.safe.address,
            },
          ],
        })
        .expect(HttpStatus.NO_CONTENT);
      await lookup().expect(HttpStatus.OK).expect({ notes: [] });

      await addSafe(workspace, proposable);
      await lookup()
        .expect(HttpStatus.OK)
        .expect(({ body }) =>
          expect(body.notes).toMatchObject([{ text: note, hidden: false }]),
        );
    });

    it('returns 422 for 101 hashes', async () => {
      const workspace = await createWorkspace();

      await getNotes({
        workspace,
        accessToken: workspace.adminAccessToken,
        chainId: uniqueChain().chainId,
        safeTxHashes: Array.from({ length: 101 }, () => safeTxHashBuilder()),
      }).expect(HttpStatus.UNPROCESSABLE_ENTITY);
    });
  });

  describe('GET /v1/spaces/:spaceId/transactions/queued', () => {
    it('carries the note on the matching transaction item', async () => {
      const { workspace, member, proposable, note } = await setUpNote();

      const response = await getQueued({
        workspace,
        accessToken: workspace.adminAccessToken,
      }).expect(HttpStatus.OK);

      const items =
        response.body.results[proposable.safe.address][
          proposable.chain.chainId
        ];
      expect(items).toContainEqual(
        expect.objectContaining({
          type: 'TRANSACTION',
          note: expect.objectContaining({
            safeTxHash: lowerCase(proposable.transaction.safeTxHash),
            text: note,
            author: member.name,
            hidden: false,
          }),
        }),
      );
    });
  });

  describe('DELETE /v1/spaces/:spaceId/transactions/notes/:chainId/:safeTxHash', () => {
    it('deletes the author’s note inside the window, after which the transaction cannot get a new one', async () => {
      const { workspace, member, proposable } = await setUpNote();

      await deleteNote({
        workspace,
        accessToken: member.accessToken,
        proposable,
      }).expect(HttpStatus.NO_CONTENT);

      await getNotes({
        workspace,
        accessToken: member.accessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect({ notes: [] });
      // The queue service rejects a second proposal of the same safeTxHash.
      const again = await propose({
        workspace,
        accessToken: member.accessToken,
        proposable,
        workspaceNote: faker.lorem.sentence(),
      });
      expect(again.status).not.toBe(HttpStatus.OK);
      await getNotes({
        workspace,
        accessToken: member.accessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect({ notes: [] });
    });

    it('returns 403 to another member', async () => {
      const { workspace, proposable } = await setUpNote();

      await deleteNote({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
      })
        .expect(HttpStatus.FORBIDDEN)
        .expect(({ body }) =>
          expect(body.message).toBe(
            'Only its author can delete a Workspace note',
          ),
        );
    });

    it('returns 404 for a transaction with no note', async () => {
      const workspace = await createWorkspace();
      const proposable = await buildProposable(uniqueChain());
      await addSafe(workspace, proposable);
      await grantNotes(workspace);
      mockUpstreams({ proposables: [proposable] });

      await deleteNote({
        workspace,
        accessToken: workspace.adminAccessToken,
        proposable,
      })
        .expect(HttpStatus.NOT_FOUND)
        .expect(({ body }) =>
          expect(body.message).toBe('This transaction has no Workspace note'),
        );
    });
  });

  it.runIf(encryption)(
    'stores the Safe, the hash and the text as ciphertext, with a blind index, and returns them in plaintext',
    async () => {
      const { workspace, member, proposable, note } = await setUpNote();

      const rows: Array<Record<string, string | null>> =
        await postgresDatabaseService
          .getDataSource()
          .query(
            `SELECT "safe_address", "safe_tx_hash", "safe_tx_hash_index", "note" FROM "space_transaction_notes" WHERE "space_id" = $1`,
            [workspace.spaceId],
          );
      expect(rows).toHaveLength(1);
      const [row] = rows;
      for (const [column, plaintext] of [
        ['safe_address', proposable.safe.address],
        ['safe_tx_hash', proposable.transaction.safeTxHash],
        ['note', note],
      ]) {
        expect(row[column]).toMatch(/^kms:v1:/);
        expect(row[column]?.toLowerCase()).not.toContain(
          plaintext.toLowerCase(),
        );
      }
      expect(row.safe_tx_hash_index).not.toBeNull();

      await getNotes({
        workspace,
        accessToken: member.accessToken,
        chainId: proposable.chain.chainId,
        safeTxHashes: [proposable.transaction.safeTxHash],
      })
        .expect(HttpStatus.OK)
        .expect(({ body }) =>
          expect(body.notes).toMatchObject([
            {
              safeTxHash: lowerCase(proposable.transaction.safeTxHash),
              text: note,
              isMine: true,
            },
          ]),
        );
    },
  );

  it('keeps a note to its Workspace, even when another Workspace holds the same Safe', async () => {
    const { proposable } = await setUpNote();
    const otherWorkspace = await createWorkspace();
    await addSafe(otherWorkspace, proposable);
    await grantNotes(otherWorkspace);

    await getNotes({
      workspace: otherWorkspace,
      accessToken: otherWorkspace.adminAccessToken,
      chainId: proposable.chain.chainId,
      safeTxHashes: [proposable.transaction.safeTxHash],
    })
      .expect(HttpStatus.OK)
      .expect({ notes: [] });
    await deleteNote({
      workspace: otherWorkspace,
      accessToken: otherWorkspace.adminAccessToken,
      proposable,
    }).expect(HttpStatus.NOT_FOUND);
  });

  it('returns 403 to a non-member on propose, GET notes and DELETE', async () => {
    const { workspace, proposable } = await setUpNote();
    const stranger = await createWorkspace();
    networkService.post.mockClear();

    await propose({
      workspace,
      accessToken: stranger.adminAccessToken,
      proposable,
      workspaceNote: faker.lorem.sentence(),
    }).expect(HttpStatus.FORBIDDEN);
    await getNotes({
      workspace,
      accessToken: stranger.adminAccessToken,
      chainId: proposable.chain.chainId,
      safeTxHashes: [proposable.transaction.safeTxHash],
    }).expect(HttpStatus.FORBIDDEN);
    await deleteNote({
      workspace,
      accessToken: stranger.adminAccessToken,
      proposable,
    }).expect(HttpStatus.FORBIDDEN);
    expect(networkService.post).not.toHaveBeenCalled();
  });

  it('returns notes hidden from GET notes and GET queued after the plan is dropped, and DELETE returns 402', async () => {
    const { workspace, member, proposable } = await setUpNote();
    const hidden = {
      chainId: proposable.chain.chainId,
      safeTxHash: lowerCase(proposable.transaction.safeTxHash),
      hidden: true,
      text: null,
      author: null,
      createdAt: null,
      isMine: false,
    };

    await dropPlan(workspace);

    await getNotes({
      workspace,
      accessToken: member.accessToken,
      chainId: proposable.chain.chainId,
      safeTxHashes: [proposable.transaction.safeTxHash],
    })
      .expect(HttpStatus.OK)
      .expect({ notes: [hidden] });
    const queued = await getQueued({
      workspace,
      accessToken: member.accessToken,
    }).expect(HttpStatus.OK);
    expect(
      queued.body.results[proposable.safe.address][proposable.chain.chainId],
    ).toContainEqual(expect.objectContaining({ note: hidden }));
    await deleteNote({
      workspace,
      accessToken: member.accessToken,
      proposable,
    }).expect(HttpStatus.PAYMENT_REQUIRED);
  });
});

describe('Workspace notes routes on a chain without the WORKSPACE_NOTES flag', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let networkService: MockedObject<INetworkService>;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);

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
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      cacheKeyPrefix: testDatabaseName,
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
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app?.close();
    await testDbFactory.destroyTestDatabase(testDatabase);
  });

  it('returns 403 on all three routes when a note is involved', async () => {
    const { accessToken, spaceUuid } = await createSpaceForSignerFixture({
      app,
      jwtService,
      postgresDatabaseService,
    });
    const proposable = await buildProposable(uniqueChain([]));
    const { chain, safe, proposal, transaction } = proposable;
    serveChainFlags({ app, networkService, chains: [chain] });
    // In the Workspace, so a proposal reaches the check of its note.
    const added = await addSafesFixture({
      app,
      spaceUuid,
      accessToken,
      safes: [{ chainId: chain.chainId, address: safe.address }],
    });
    expect(added.status).toBe(HttpStatus.CREATED);
    const isChainRejection = ({ body }: request.Response): void =>
      expect(body.message).toBe(
        'Workspace notes are not available on this chain',
      );

    await request(app.getHttpServer())
      .post(
        `/v1/spaces/${spaceUuid}/transactions/${chain.chainId}/${safe.address}/propose`,
      )
      .set('Cookie', [`access_token=${accessToken}`])
      .send({ ...proposal, workspaceNote: faker.lorem.sentence() })
      .expect(HttpStatus.FORBIDDEN)
      .expect(isChainRejection);
    await request(app.getHttpServer())
      .get(`/v1/spaces/${spaceUuid}/transactions/notes`)
      .query({ chainId: chain.chainId, safeTxHashes: transaction.safeTxHash })
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.FORBIDDEN)
      .expect(isChainRejection);
    await request(app.getHttpServer())
      .delete(
        `/v1/spaces/${spaceUuid}/transactions/notes/${chain.chainId}/${transaction.safeTxHash}`,
      )
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.FORBIDDEN)
      .expect(isChainRejection);
  });
});

describe('Workspace notes rate limit', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let networkService: MockedObject<INetworkService>;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  beforeAll(async () => {
    testDatabase = await testDbFactory.createTestDatabase(testDatabaseName);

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
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
      spaces: {
        ...defaultConfiguration.spaces,
        rateLimit: {
          ...defaultConfiguration.spaces.rateLimit,
          transactionNotes: { max: 1, windowSeconds: 60 },
        },
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      cacheKeyPrefix: testDatabaseName,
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
    postgresDatabaseService = moduleFixture.get(PostgresDatabaseService);
    networkService = moduleFixture.get(NetworkService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterAll(async () => {
    await app?.close();
    await testDbFactory.destroyTestDatabase(testDatabase);
  });

  it('returns 429 once the limit is reached, counting propose and DELETE apart', async () => {
    const { accessToken, spaceUuid } = await createSpaceForSignerFixture({
      app,
      jwtService,
      postgresDatabaseService,
    });
    const { chain, safe, proposal, transaction } = await buildProposable(
      uniqueChain(),
    );
    serveChainFlags({ app, networkService, chains: [chain] });
    const propose = (): request.Test =>
      request(app.getHttpServer())
        .post(
          `/v1/spaces/${spaceUuid}/transactions/${chain.chainId}/${safe.address}/propose`,
        )
        .set('Cookie', [`access_token=${accessToken}`])
        .send(proposal);
    const deleteNote = (): request.Test =>
      request(app.getHttpServer())
        .delete(
          `/v1/spaces/${spaceUuid}/transactions/notes/${chain.chainId}/${transaction.safeTxHash}`,
        )
        .set('Cookie', [`access_token=${accessToken}`]);

    // A proposal counts with or without a note; this one is then refused
    // because its Safe is not in the Workspace.
    await propose().expect(HttpStatus.FORBIDDEN);
    await propose().expect(HttpStatus.TOO_MANY_REQUESTS);
    // DELETE has its own budget.
    await deleteNote().expect(HttpStatus.NOT_FOUND);
    await deleteNote().expect(HttpStatus.TOO_MANY_REQUESTS);
  });
});
