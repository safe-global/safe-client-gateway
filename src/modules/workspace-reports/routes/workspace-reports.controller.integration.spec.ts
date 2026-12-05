// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:net';
import { faker } from '@faker-js/faker';
import { HttpStatus, type INestApplication } from '@nestjs/common';
import type postgres from 'postgres';
import request from 'supertest';
import { type Address, getAddress, numberToHex } from 'viem';
import type { Mock, MockedObject } from 'vitest';
import { TestDbFactory } from '#/__tests__/db.factory';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import {
  addSafes,
  createSpaceForSigner,
} from '#/__tests__/util/space-fixtures';
import { IConfigurationService } from '#/config/configuration.service.interface';
import configuration from '#/config/entities/__tests__/configuration';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { NetworkService } from '#/datasources/network/network.service.interface';
import {
  zerionAttributesBuilder,
  zerionBalanceBuilder,
  zerionFungibleInfoBuilder,
  zerionImplementationBuilder,
} from '#/modules/balances/datasources/entities/__tests__/zerion-balance.entity.builder';
import type { ZerionBalance } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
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

/** Zerion's chain list, as served by GET /v1/chains. */
const zerionChainsResponse = {
  data: (
    [
      [firstNetwork, firstChainId],
      [secondNetwork, secondChainId],
    ] as const
  ).map(([id, chainId]) => ({
    type: 'chain',
    id,
    attributes: { external_id: numberToHex(chainId), name: id, icon: null },
  })),
};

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

describe('SpacesReportsController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;
  let postgresDatabaseService: PostgresDatabaseService;
  let networkService: MockedObject<INetworkService>;
  let safeConfigUrl: string;
  let zerionBaseUri: string;

  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testDbFactory = new TestDbFactory();
  let testDatabase: postgres.Sql;

  // Above the dust threshold of the test configuration.
  const fiat = (): number => faker.number.int({ min: 1_000, max: 100_000 });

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
        zerion: true,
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

    const configurationService = moduleFixture.get<IConfigurationService>(
      IConfigurationService,
    );
    safeConfigUrl = configurationService.getOrThrow('safeConfig.baseUri');
    zerionBaseUri = configurationService.getOrThrow(
      'balances.providers.zerion.baseUri',
    );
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

  beforeEach(() => {
    vi.resetAllMocks();
    networkService.get.mockImplementation(({ url }) =>
      Promise.reject(new Error(`No matching rule for url: ${url}`)),
    );
  });

  const mockUpstreams = (args: {
    chains: Array<Chain>;
    address: Address;
    rows: Array<ZerionBalance>;
  }): Mock<() => void> => {
    const getPositions = vi.fn<() => void>();
    networkService.get.mockImplementation(({ url }) => {
      const chain = args.chains.find(
        ({ chainId }) => url === `${safeConfigUrl}/api/v1/chains/${chainId}`,
      );
      if (chain) {
        return Promise.resolve({ data: rawify(chain), status: 200 });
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

  const path = (spaceUuid: string): string =>
    `/v1/spaces/${spaceUuid}/reports/now`;

  it('rejects a request without a JWT', async () => {
    const { spaceUuid } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });

    await request(app.getHttpServer())
      .get(path(spaceUuid))
      .expect(HttpStatus.FORBIDDEN);
  });

  it('rejects a caller who is not a member of the Workspace', async () => {
    const { spaceUuid } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });
    const { accessToken: strangerAccessToken } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });

    const response = await request(app.getHttpServer())
      .get(path(spaceUuid))
      .set('Cookie', [`access_token=${strangerAccessToken}`]);

    expect(response.status).toBe(HttpStatus.FORBIDDEN);
    expect(response.body).toMatchObject({
      message: 'User is not a member of this workspace',
    });
  });

  it('returns 404 for an unknown Workspace', async () => {
    const { accessToken } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });

    await request(app.getHttpServer())
      .get(path(faker.string.uuid()))
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.NOT_FOUND);
  });

  it('returns 400 for a Workspace identifier that is not a UUID', async () => {
    const { accessToken } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });

    await request(app.getHttpServer())
      .get(path(faker.string.alphanumeric(12)))
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.BAD_REQUEST);
  });

  it('returns the report of every Safe and chain to a member', async () => {
    const { accessToken, spaceUuid } = await createSpaceForSigner({
      app,
      jwtService,
      postgresDatabaseService,
    });
    const address = getAddress(faker.finance.ethereumAddress());
    const chains = [firstChainId, secondChainId].map((chainId) =>
      chainBuilder()
        .with('chainId', String(chainId))
        .with('isTestnet', false)
        .build(),
    );
    const [onFirst, onSecond] = faker.helpers.uniqueArray(fiat, 2);
    const getPositions = mockUpstreams({
      chains,
      address,
      rows: [
        zerionRow(firstNetwork, onFirst),
        zerionRow(secondNetwork, onSecond),
      ],
    });
    await addSafes({
      app,
      spaceUuid,
      accessToken,
      safes: chains.map(({ chainId }) => ({ chainId, address })),
    }).then((response) => expect(response.status).toBe(HttpStatus.CREATED));

    const response = await request(app.getHttpServer())
      .get(path(spaceUuid))
      .set('Cookie', [`access_token=${accessToken}`])
      .expect(HttpStatus.OK);

    const [high, low] =
      onFirst > onSecond
        ? [
            { chainId: String(firstChainId), value: onFirst },
            { chainId: String(secondChainId), value: onSecond },
          ]
        : [
            { chainId: String(secondChainId), value: onSecond },
            { chainId: String(firstChainId), value: onFirst },
          ];
    expect(response.body).toEqual({
      currency: 'USD',
      generatedAt: expect.stringMatching(ISO_DATE),
      total: String(onFirst + onSecond),
      safes: [high, low].map(({ chainId, value }) => ({
        chainId,
        address,
        name: null,
        status: 'ok',
        fetchedAt: expect.stringMatching(ISO_DATE),
        total: String(value),
        assets: [
          expect.objectContaining({
            kind: 'token',
            protocol: null,
            positionType: null,
            value: String(value),
          }),
        ],
      })),
    });
    // One snapshot covers both chains of the address.
    expect(getPositions).toHaveBeenCalledTimes(1);
  });
});
