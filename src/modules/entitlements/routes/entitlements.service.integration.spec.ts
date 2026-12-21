// SPDX-License-Identifier: FSL-1.1-MIT

import { randomUUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import {
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type ObjectLiteral } from 'typeorm';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { Feature } from '#/modules/entitlements/datasources/entities/feature.entity.db';
import { SpaceFeatureUsage } from '#/modules/entitlements/datasources/entities/space-feature-usage.entity.db';
import { SpaceSubscription } from '#/modules/entitlements/datasources/entities/space-subscription.entity.db';
import { SubscriptionEntitlement } from '#/modules/entitlements/datasources/entities/subscription-entitlement.entity.db';
import { featureBuilder } from '#/modules/entitlements/domain/entities/__tests__/feature.builder';
import {
  materializedSubscriptionBuilder,
  parsedEntitlementBuilder,
} from '#/modules/entitlements/domain/entities/__tests__/materialized-subscription.builder';
import {
  FEATURE_KEYS,
  FeatureType,
  INTERNAL_FEATURE_KEYS,
  isFeatureKey,
  isInternalFeatureKey,
  PAID_FEATURES_ON_TRIAL_FEATURE_KEY,
} from '#/modules/entitlements/domain/entities/feature.entity';
import type { MaterializedSubscription } from '#/modules/entitlements/domain/entities/materialized-subscription.entity';
import type { ConsumedQuota } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import {
  type ActiveSubscriptionStatus,
  isStockMeteredFeature,
} from '#/modules/entitlements/domain/entitlements.constants';
import { FEATURE_NOT_GRANTED_ERROR_CODE } from '#/modules/entitlements/domain/errors/feature-not-granted.error';
import { QUOTA_EXCEEDED_ERROR_CODE } from '#/modules/entitlements/domain/errors/quota-exceeded.error';
import { FeaturesRepository } from '#/modules/entitlements/domain/features.repository';
import { SpaceFeatureUsageRepository } from '#/modules/entitlements/domain/space-feature-usage.repository';
import { SubscriptionEntitlementsRepository } from '#/modules/entitlements/domain/subscription-entitlements.repository';
import { SubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository';
import { EntitlementsService } from '#/modules/entitlements/routes/entitlements.service';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import { SpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

// The suite owns its catalog: only `safe_seats` and `copilot_scans` are
// signed off and seeded by a migration, so the branches below are exercised
// against fixtures rather than the shipped catalog. The fixtures below cover
// every resolution branch
// the repository implements — binary, value, stock-metered (usage is a live
// COUNT over an existing table) and event-metered (usage is a period-keyed
// `space_feature_usage` counter). Keys come from the real `FeatureKey` enum
// because the repository dispatches stock counting by key.
const FREE_SAFE_SEATS = 2;
const SPONSORED_PERIOD_DAYS = 30;

const FEATURE_FIXTURES = [
  featureBuilder()
    .with('key', 'security_hub')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  // A second binary, never purchased by any test, so the "unpurchased feature
  // falls back to the Free default" branch stays covered.
  featureBuilder()
    .with('key', 'pay_from_safe')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  // `resetsAt` is null by key here: seats are stock-metered.
  featureBuilder()
    .with('key', 'safe_seats')
    .with('type', FeatureType.Metered)
    .with('freeEnabled', true)
    .with('freeQuota', FREE_SAFE_SEATS)
    .build(),
  featureBuilder()
    .with('key', 'copilot_scans')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  // Free-disabled by default so the "disabled admits no usage" path is
  // covered; the `consume` tests enable it explicitly.
  featureBuilder()
    .with('key', 'sponsored_transactions')
    .with('type', FeatureType.Metered)
    .with('freeEnabled', false)
    .with('freeQuota', 0)
    .with('freePeriod', SPONSORED_PERIOD_DAYS)
    .build(),
  featureBuilder()
    .with('key', 'policies')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  featureBuilder()
    .with('key', 'safenet_checks')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  featureBuilder()
    .with('key', 'workspace_notes')
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
  featureBuilder()
    .with('key', 'swap_fee_tier')
    .with('type', FeatureType.Value)
    .with('freeEnabled', true)
    .with('freeValue', 'free')
    .build(),
  // Internal: configures the subscription, never published.
  featureBuilder()
    .with('key', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
    .with('type', FeatureType.Binary)
    .with('freeEnabled', false)
    .build(),
];

// Ordering stamps are asserted on and compared against each other, so they
// stay literal rather than faker-random.
const FIRST_STAMP = new Date('2026-08-17T12:00:00.000Z');

const ENFORCEMENT_OFF = new Date('2099-01-01T00:00:00.000Z');
const ENFORCEMENT_ON = new Date('2020-01-01T00:00:00.000Z');

describe('EntitlementsService', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  // The service composes the per-table repositories; exercised here against
  // the real database so queries and derivation rules are covered end to end.
  let service: EntitlementsService;
  // The same service with the enforcement date already past.
  let enforcingService: EntitlementsService;
  // Exposed because one test builds a service with no date configured.
  let buildService: (
    enforcementStartsAt: Date | undefined,
  ) => EntitlementsService;
  let subscriptionsRepository: SubscriptionsRepository;
  let seededFeatureKeys: Array<string> = [];

  // Not faker: a fixed FAKER_SEED would hand every spec file the same name.
  const testDatabaseName = `test_${randomUUID().replaceAll('-', '')}`;
  const testConfiguration = configuration();

  const fakeCacheService = new FakeCacheService();

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [
      Member,
      Space,
      SpaceSafe,
      User,
      Wallet,
      Feature,
      SpaceSubscription,
      SubscriptionEntitlement,
      SpaceFeatureUsage,
    ],
  });

  // Stubs for the collaborating modules' repositories: thin adapters over the
  // same test database, so the queries they stand in for still run for real.
  // Their production implementations are covered by their own specs.
  const spacesRepositoryStub = {
    findOne: async (args: Parameters<ISpacesRepository['findOne']>[0]) =>
      await dataSource.getRepository(Space).findOne(args),
    findUuidById: async (id: Space['id']): Promise<Space['uuid']> => {
      const space = await dataSource
        .getRepository(Space)
        .findOne({ where: { id }, select: { uuid: true } });
      if (!space) {
        throw new NotFoundException('Workspace not found.');
      }
      return space.uuid;
    },
    findCreatedAtById: async (id: Space['id']): Promise<Space['createdAt']> => {
      const space = await dataSource
        .getRepository(Space)
        .findOne({ where: { id }, select: { createdAt: true } });
      if (!space) {
        throw new NotFoundException('Workspace not found.');
      }
      return space.createdAt;
    },
  } as unknown as ISpacesRepository;

  const membersRepositoryStub = {
    findOne: async (where: Parameters<IMembersRepository['findOne']>[0]) =>
      await dataSource.getRepository(Member).findOne({ where }),
    find: async (args: Parameters<IMembersRepository['find']>[0]) =>
      await dataSource.getRepository(Member).find(args),
  } as unknown as IMembersRepository;

  beforeAll(async () => {
    const testDataSource = new DataSource({
      ...postgresConfig({
        ...testConfiguration.db.connection.postgres,
        type: 'postgres',
        database: 'postgres',
      }),
    });
    const testPostgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      testDataSource,
    );
    await testPostgresDatabaseService.initializeDatabaseConnection();
    await testPostgresDatabaseService
      .getDataSource()
      .query(`CREATE DATABASE ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();

    postgresDatabaseService = new PostgresDatabaseService(
      mockLoggingService,
      dataSource,
    );
    await postgresDatabaseService.initializeDatabaseConnection();

    const mockConfigService = {
      getOrThrow: vi.fn().mockImplementation((key: string) => {
        if (key === 'db.migrator.numberOfRetries') {
          return testConfiguration.db.migrator.numberOfRetries;
        }
        if (key === 'db.migrator.retryAfterMs') {
          return testConfiguration.db.migrator.retryAfterMs;
        }
      }),
    } as MockedObject<ConfigService>;
    const migrator = new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    );
    await migrator.migrate();
    seededFeatureKeys = (
      await dataSource.getRepository(Feature).find({ select: { key: true } })
    ).map((feature) => feature.key);
    await deleteAll(Feature);

    subscriptionsRepository = new SubscriptionsRepository(
      postgresDatabaseService,
    );
    buildService = (
      enforcementStartsAt: Date | undefined,
    ): EntitlementsService => {
      const configurationService = new FakeConfigurationService();
      configurationService.set(
        'entitlements.enforcementStartsAt',
        enforcementStartsAt,
      );
      configurationService.set(
        'expirationTimeInSeconds.entitlements',
        testConfiguration.expirationTimeInSeconds.entitlements,
      );
      configurationService.set(
        'spaces.maxSafesPerSpace',
        testConfiguration.spaces.maxSafesPerSpace,
      );
      return new EntitlementsService(
        new FeaturesRepository(postgresDatabaseService),
        subscriptionsRepository,
        new SubscriptionEntitlementsRepository(postgresDatabaseService),
        new SpaceFeatureUsageRepository(postgresDatabaseService),
        spacesRepositoryStub,
        new SpaceSafesRepository(
          postgresDatabaseService,
          createMockSpaceAuditRepository(),
          createMockSpaceEncryptionService(),
        ),
        membersRepositoryStub,
        postgresDatabaseService,
        fakeCacheService,
        configurationService,
        mockLoggingService,
      );
    };
    // Enforcement is off by default here, as in production.
    service = buildService(ENFORCEMENT_OFF);
    enforcingService = buildService(ENFORCEMENT_ON);
  });

  // Pristine catalog per test: some tests mutate feature rows (changing the
  // Free tier is an UPDATE on the catalog, per the RFC).
  beforeEach(async () => {
    await dataSource.getRepository(Feature).insert(FEATURE_FIXTURES);
  });

  afterEach(async () => {
    // Delete in dependency order; `features` last, as the usage and
    // entitlement rows reference it with ON DELETE RESTRICT.
    await deleteAll(SpaceFeatureUsage);
    await deleteAll(SubscriptionEntitlement);
    await deleteAll(SpaceSubscription);
    await deleteAll(Member);
    await deleteAll(SpaceSafe);
    await deleteAll(Space);
    await deleteAll(Wallet);
    await deleteAll(User);
    await deleteAll(Feature);
    fakeCacheService.clear();
  });

  afterAll(async () => {
    await postgresDatabaseService.getDataSource().dropDatabase();
    await postgresDatabaseService.destroyDatabaseConnection();
  });

  async function deleteAll<T extends ObjectLiteral>(entity: {
    new (): T;
  }): Promise<void> {
    await dataSource
      .getRepository(entity)
      .createQueryBuilder()
      .delete()
      .execute();
  }

  async function createSpace(): Promise<number> {
    const inserted = await dataSource.getRepository(Space).insert({
      name: nameBuilder(),
      status: 'ACTIVE',
    });
    return inserted.generatedMaps[0].id as number;
  }

  // The usage counter is keyed by period, and an unsubscribed workspace's
  // current period starts at its creation date.
  async function recordUsage(args: {
    spaceId: number;
    featureKey: string;
    used: number;
    periodStart?: Date;
  }): Promise<void> {
    const space = await dataSource
      .getRepository(Space)
      .findOneByOrFail({ id: args.spaceId });
    const feature = await dataSource
      .getRepository(Feature)
      .findOneByOrFail({ key: args.featureKey });
    await dataSource.getRepository(SpaceFeatureUsage).insert({
      space: { id: args.spaceId },
      feature: { id: feature.id },
      // A Free workspace's window anchors on its creation date.
      periodStart: args.periodStart ?? space.createdAt,
      used: args.used,
    });
  }

  async function addSafes(spaceId: number, count: number): Promise<void> {
    const base = Date.now() - count * 60_000;
    for (let i = 0; i < count; i++) {
      await dataSource.getRepository(SpaceSafe).insert({
        space: { id: spaceId },
        chainId: '1',
        address: getAddress(faker.finance.ethereumAddress()),
        addressIndex: null,
        createdAt: new Date(base + i * 60_000),
      });
    }
  }

  async function addActiveMember(spaceId: number): Promise<number> {
    const user = await dataSource.getRepository(User).insert({
      status: 'ACTIVE',
    });
    const userId = user.generatedMaps[0].id as number;
    await dataSource.getRepository(Member).insert({
      user: { id: userId },
      space: { id: spaceId },
      name: faker.person.firstName(),
      role: 'MEMBER',
      status: 'ACTIVE',
      inviteExpiresAt: null,
    });
    return userId;
  }

  async function joinSpace(args: {
    userId: number;
    spaceId: number;
    status: Member['status'];
  }): Promise<void> {
    await dataSource.getRepository(Member).insert({
      user: { id: args.userId },
      space: { id: args.spaceId },
      name: faker.person.firstName(),
      role: 'MEMBER',
      status: args.status,
      inviteExpiresAt: null,
    });
  }

  async function spaceUuidOf(spaceId: number): Promise<Space['uuid']> {
    const space = await dataSource
      .getRepository(Space)
      .findOneByOrFail({ id: spaceId });
    return space.uuid;
  }

  function authPayloadFor(userId: number): AuthPayload {
    return new AuthPayload(
      siweAuthPayloadDtoBuilder().with('sub', String(userId)).build(),
    );
  }

  function seatsOf<T extends { feature: string }>(result: {
    entitlements: Array<T>;
  }): T | undefined {
    return result.entitlements.find(
      (entitlement) => entitlement.feature === 'safe_seats',
    );
  }

  let stampSequence = 0;
  function nextStamp(): Date {
    stampSequence += 1;
    return new Date(FIRST_STAMP.getTime() + stampSequence * 1_000);
  }

  async function materializeFromEvent(args: {
    spaceId: number;
    subscription: MaterializedSubscription;
    eventAt?: Date;
  }): Promise<boolean> {
    return await service.materializeFromEvent({
      spaceId: args.spaceId,
      subscription: args.subscription,
      eventAt: args.eventAt ?? nextStamp(),
    });
  }

  async function materializeAuthoritative(args: {
    spaceId: number;
    subscriptions: Array<MaterializedSubscription>;
    triggerEventAt?: Date | null;
    observedEventAt?: Date | null;
  }): Promise<boolean> {
    return await service.materializeAuthoritative({
      spaceId: args.spaceId,
      subscriptions: args.subscriptions,
      triggerEventAt:
        args.triggerEventAt === undefined ? nextStamp() : args.triggerEventAt,
      // What a real caller observes before it fetches, read through the same
      // query it uses — a case simulating a concurrent write passes its own.
      observedEventAt:
        args.observedEventAt === undefined
          ? await subscriptionsRepository.getLastEventAt(args.spaceId)
          : args.observedEventAt,
    });
  }

  async function getSubscriptions(): Promise<Array<SpaceSubscription>> {
    return await dataSource.getRepository(SpaceSubscription).find({
      relations: { entitlements: { feature: true } },
      order: { id: 'ASC' },
    });
  }

  describe('feature catalog fixtures', () => {
    // The DB-vs-catalog drift guard belongs with the seed migration, which
    // ships once product signs the real values off. What matters here is that
    // the fixtures round-trip correctly and stay an exhaustive sample of the
    // catalog.
    it('round-trips fixture types through the database and covers every feature type', async () => {
      const features = await dataSource.getRepository(Feature).find();
      const typeByKey = new Map(
        FEATURE_FIXTURES.map((fixture) => [fixture.key, fixture.type]),
      );

      expect(features).toHaveLength(FEATURE_FIXTURES.length);
      for (const feature of features) {
        expect(feature.type).toBe(typeByKey.get(feature.key));
      }
      expect(new Set(features.map((feature) => feature.type))).toStrictEqual(
        new Set(Object.values(FeatureType)),
      );
    });

    it('covers both metered flavors: stock-counted and event-counted', () => {
      const metered = FEATURE_FIXTURES.filter(
        (fixture) => fixture.type === 'metered',
      );

      expect(
        metered.filter((fixture) => isStockMeteredFeature(fixture)),
      ).not.toHaveLength(0);
      expect(
        metered.filter((fixture) => !isStockMeteredFeature(fixture)),
      ).not.toHaveLength(0);
    });
  });

  it('publishes every feature key the migrations seed, bar the internal ones', () => {
    expect([...seededFeatureKeys].sort()).toStrictEqual(
      [...FEATURE_KEYS, ...INTERNAL_FEATURE_KEYS].sort(),
    );
  });

  describe('resolveEntitlements', () => {
    it('resolves the Free branch from catalog defaults when no subscription exists', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 2);

      const result = await service.resolveEntitlements(spaceId);

      expect(result.plan).toBeNull();
      // One resolved entitlement per catalog row, always.
      expect(result.entitlements).toHaveLength(FEATURE_FIXTURES.length);

      const byFeature = new Map(
        result.entitlements.map((entitlement) => [
          entitlement.feature,
          entitlement,
        ]),
      );
      expect(byFeature.get('safe_seats')).toStrictEqual({
        feature: 'safe_seats',
        type: FeatureType.Metered,
        enabled: true,
        quota: FREE_SAFE_SEATS,
        used: 2,
        resetsAt: null,
      });
      expect(byFeature.get('security_hub')).toStrictEqual({
        feature: 'security_hub',
        type: FeatureType.Binary,
        enabled: false,
      });
      expect(byFeature.get('swap_fee_tier')).toStrictEqual({
        feature: 'swap_fee_tier',
        type: FeatureType.Value,
        enabled: true,
        value: 'free',
      });
      // Event-metered on the Free tier: disabled, so no usage is admitted.
      expect(byFeature.get('sponsored_transactions')).toMatchObject({
        type: FeatureType.Metered,
        enabled: false,
        quota: 0,
        used: 0,
      });
    });

    it('reads event-metered usage from the current period counter', async () => {
      const spaceId = await createSpace();
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: 7,
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(
        result.entitlements.find(
          (entitlement) => entitlement.feature === 'sponsored_transactions',
        ),
      ).toMatchObject({ used: 7, quota: 0 });
    });

    it('reports workspace_notes as granted on an active subscription with no purchased row, and off on Free', async () => {
      const paidSpaceId = await createSpace();
      await materializeFromEvent({
        spaceId: paidSpaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('entitlements', [])
          .build(),
      });
      const freeSpaceId = await createSpace();

      const paid = await service.resolveEntitlements(paidSpaceId);
      const free = await service.resolveEntitlements(freeSpaceId);

      expect(
        paid.entitlements.find(({ feature }) => feature === 'workspace_notes'),
      ).toStrictEqual({
        feature: 'workspace_notes',
        type: FeatureType.Binary,
        enabled: true,
      });
      expect(
        paid.entitlements.find(({ feature }) => feature === 'policies'),
      ).toStrictEqual({
        feature: 'policies',
        type: FeatureType.Binary,
        enabled: false,
      });
      expect(
        free.entitlements.find(({ feature }) => feature === 'workspace_notes'),
      ).toStrictEqual({
        feature: 'workspace_notes',
        type: FeatureType.Binary,
        enabled: false,
      });
    });

    it('resolves the paid branch with Free fallback for unpurchased features', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('planId', 'business')
        .with('planName', 'Business')
        .with('currentPeriodStart', new Date('2026-07-01T00:00:00Z'))
        .with('currentPeriodEnd', new Date('2026-08-01T00:00:00Z'))
        .with('entitlements', [
          { featureKey: 'safe_seats', enabled: true, quota: 20, value: null },
          {
            featureKey: 'security_hub',
            enabled: true,
            quota: null,
            value: null,
          },
          {
            featureKey: 'swap_fee_tier',
            enabled: true,
            quota: null,
            value: 'business',
          },
          {
            featureKey: 'sponsored_transactions',
            enabled: true,
            quota: null,
            value: null,
          },
        ])
        .build();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [subscription],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(result.plan).toStrictEqual({
        id: 'business',
        name: 'Business',
        cycleEndsAt: new Date('2026-08-01T00:00:00Z'),
        status: 'active',
      });
      const byFeature = new Map(
        result.entitlements.map((entitlement) => [
          entitlement.feature,
          entitlement,
        ]),
      );
      expect(byFeature.get('safe_seats')).toMatchObject({ quota: 20 });
      expect(byFeature.get('security_hub')).toMatchObject({ enabled: true });
      expect(byFeature.get('swap_fee_tier')).toMatchObject({
        value: 'business',
      });
      // Unlimited: quota null, and the reset anchors on the billing cycle.
      expect(byFeature.get('sponsored_transactions')).toMatchObject({
        quota: null,
        resetsAt: new Date('2026-08-01T00:00:00Z'),
      });
      // Not purchased → Free defaults.
      expect(byFeature.get('pay_from_safe')).toMatchObject({ enabled: false });
    });

    it('reports a trialing subscription as the plan with its status', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'trialing')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
        ])
        .build();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [subscription],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(result.plan).toStrictEqual({
        id: subscription.planId,
        name: subscription.planName,
        cycleEndsAt: subscription.currentPeriodEnd,
        status: 'trialing',
      });
    });

    it('reports no sponsored transactions on a trial, whatever its package grants', async () => {
      const spaceId = await createSpace();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'trialing')
            .with('entitlements', [
              parsedEntitlementBuilder()
                .with('featureKey', 'sponsored_transactions')
                .build(),
            ])
            .build(),
        ],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(
        result.entitlements.find(
          (entitlement) => entitlement.feature === 'sponsored_transactions',
        ),
      ).toMatchObject({ enabled: true, quota: 0 });
    });

    it('reports the purchased sponsored transactions on a trial flagged to keep paid features', async () => {
      const spaceId = await createSpace();
      const quota = faker.number.int({ min: 1, max: 1_000 });
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'trialing')
            .with('entitlements', [
              parsedEntitlementBuilder()
                .with('featureKey', 'sponsored_transactions')
                .with('quota', quota)
                .build(),
              parsedEntitlementBuilder()
                .with('featureKey', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
                .with('enabled', true)
                .with('quota', null)
                .build(),
            ])
            .build(),
        ],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(
        result.entitlements.find(
          (entitlement) => entitlement.feature === 'sponsored_transactions',
        ),
      ).toMatchObject({ enabled: true, quota });
    });

    it('reports no sponsored transactions on a trial whose flag is switched off', async () => {
      const spaceId = await createSpace();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'trialing')
            .with('entitlements', [
              parsedEntitlementBuilder()
                .with('featureKey', 'sponsored_transactions')
                .build(),
              parsedEntitlementBuilder()
                .with('featureKey', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
                .with('enabled', false)
                .with('quota', null)
                .build(),
            ])
            .build(),
        ],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(
        result.entitlements.find(
          (entitlement) => entitlement.feature === 'sponsored_transactions',
        ),
      ).toMatchObject({ enabled: true, quota: 0 });
    });

    it('reports usage over the Free quota without inflating it', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, FREE_SAFE_SEATS + 2);

      const result = await service.resolveEntitlements(spaceId);

      // Quota is never inflated; used > quota is legal, and that legal state is
      // what the endpoint names as over-limit.
      expect(seatsOf(result)).toMatchObject({
        quota: FREE_SAFE_SEATS,
        used: FREE_SAFE_SEATS + 2,
      });
    });

    it('reports no over-limit feature when the plan grants an unlimited quota', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, FREE_SAFE_SEATS + 2);
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'active')
            .with('upstreamSubscriptionId', 'sub_unlimited')
            .with('entitlements', [
              {
                featureKey: 'safe_seats',
                enabled: true,
                quota: null,
                value: null,
              },
            ])
            .build(),
        ],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(seatsOf(result)).toMatchObject({
        quota: null,
        used: FREE_SAFE_SEATS + 2,
      });
    });

    it('falls back to the Free quota once the subscription is canceled', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, FREE_SAFE_SEATS + 1);

      // Buy a plan above usage, then cancel it.
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'active')
            .with('upstreamSubscriptionId', 'sub_1')
            .with('entitlements', [
              {
                featureKey: 'safe_seats',
                enabled: true,
                quota: 5,
                value: null,
              },
            ])
            .build(),
        ],
      });
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('upstreamSubscriptionId', 'sub_1')
            .with('status', 'canceled')
            .with('entitlements', null)
            .build(),
        ],
      });

      const result = await service.resolveEntitlements(spaceId);

      expect(seatsOf(result)).toMatchObject({
        quota: FREE_SAFE_SEATS,
        used: 3,
      });
    });
  });

  describe('materialize', () => {
    it('writes the subscription and its purchased package', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('planId', 'business')
        .with('planName', 'Business')
        .with('planCode', 'BUS-10-A')
        .with('currentPeriodStart', new Date('2026-07-01T00:00:00Z'))
        .with('currentPeriodEnd', new Date('2026-08-01T00:00:00Z'))
        .with('entitlements', [
          { featureKey: 'safe_seats', enabled: true, quota: 10, value: null },
          {
            featureKey: 'swap_fee_tier',
            enabled: true,
            quota: null,
            value: 'business',
          },
        ])
        .build();

      await materializeFromEvent({ spaceId, subscription });

      const [persisted] = await getSubscriptions();
      expect(persisted).toMatchObject({
        upstreamSubscriptionId: subscription.upstreamSubscriptionId,
        status: 'active',
        planId: 'business',
        planName: 'Business',
        planCode: 'BUS-10-A',
        currentPeriodStart: new Date('2026-07-01T00:00:00Z'),
        currentPeriodEnd: new Date('2026-08-01T00:00:00Z'),
      });
      expect(
        (persisted.entitlements ?? []).map((entitlement) => ({
          feature: entitlement.feature.key,
          enabled: entitlement.enabled,
          quota: entitlement.quota,
          value: entitlement.value,
        })),
      ).toStrictEqual(
        expect.arrayContaining([
          {
            feature: 'safe_seats',
            enabled: true,
            quota: 10,
            value: null,
          },
          {
            feature: 'swap_fee_tier',
            enabled: true,
            quota: null,
            value: 'business',
          },
        ]),
      );
    });

    it('drops package entries whose feature is not in the catalog', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
          parsedEntitlementBuilder()
            .with('featureKey', 'not_in_the_catalog')
            .build(),
        ])
        .build();

      await materializeFromEvent({ spaceId, subscription });

      const [persisted] = await getSubscriptions();
      expect(persisted.entitlements).toHaveLength(1);
      expect(persisted.entitlements?.[0].feature.key).toBe('safe_seats');
    });

    it('is idempotent: reprocessing the same state yields the same rows', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
          parsedEntitlementBuilder().with('featureKey', 'security_hub').build(),
        ])
        .build();

      await materializeFromEvent({ spaceId, subscription });
      await materializeFromEvent({ spaceId, subscription });

      expect(await dataSource.getRepository(SpaceSubscription).count()).toBe(1);
      expect(
        await dataSource.getRepository(SubscriptionEntitlement).count(),
      ).toBe(2);
    });

    it('replaces the active slot on upgrade, keeping the old subscription as history', async () => {
      const spaceId = await createSpace();
      const oldSubscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('planId', 'starter')
        .with('entitlements', [
          parsedEntitlementBuilder()
            .with('featureKey', 'safe_seats')
            .with('quota', 5)
            .build(),
        ])
        .build();
      await materializeFromEvent({ spaceId, subscription: oldSubscription });

      // Upgrade: the old subscription cancels, a new one becomes active. The
      // slot must be freed before the promotion is written, or the "one active
      // subscription per space" partial unique index rejects the batch.
      const newSubscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('planId', 'business')
        .with('entitlements', [
          parsedEntitlementBuilder()
            .with('featureKey', 'safe_seats')
            .with('quota', 20)
            .build(),
        ])
        .build();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          { ...oldSubscription, status: 'canceled', entitlements: null },
          newSubscription,
        ],
      });

      const subscriptions = await getSubscriptions();
      expect(subscriptions).toHaveLength(2);

      const byUpstreamId = new Map(
        subscriptions.map((subscription) => [
          subscription.upstreamSubscriptionId,
          subscription,
        ]),
      );
      // The outgoing subscription keeps its row, and its old package, as
      // history — the RFC requires this as an audit trail, not a bug: an
      // effective package is always read through the active subscription,
      // so the stale entitlements below are inert, never re-surfaced.
      const outgoing = byUpstreamId.get(oldSubscription.upstreamSubscriptionId);
      expect(outgoing).toMatchObject({ status: 'canceled', planId: 'starter' });
      expect(outgoing?.entitlements).toHaveLength(1);
      expect(outgoing?.entitlements?.[0]).toMatchObject({ quota: 5 });
      const incoming = byUpstreamId.get(newSubscription.upstreamSubscriptionId);
      expect(incoming).toMatchObject({ status: 'active', planId: 'business' });
      expect(incoming?.entitlements).toHaveLength(1);
      expect(incoming?.entitlements?.[0]).toMatchObject({ quota: 20 });
    });

    it('accepts a batch that lists the promotion before the demotion', async () => {
      const spaceId = await createSpace();
      const oldSubscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
        ])
        .build();
      await materializeFromEvent({ spaceId, subscription: oldSubscription });

      // Same upgrade as above, but with the incoming (active) subscription
      // listed FIRST: input order must not matter, which only holds because
      // materialize() frees the slot up front. Writing the batch in the given
      // order alone would violate the "one active per space" partial unique
      // index on the promotion's INSERT.
      const newSubscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
        ])
        .build();
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          newSubscription,
          { ...oldSubscription, status: 'canceled', entitlements: null },
        ],
      });

      const subscriptions = await getSubscriptions();
      const byUpstreamId = new Map(
        subscriptions.map((subscription) => [
          subscription.upstreamSubscriptionId,
          subscription,
        ]),
      );
      expect(
        byUpstreamId.get(oldSubscription.upstreamSubscriptionId),
      ).toMatchObject({
        status: 'canceled',
      });
      expect(
        byUpstreamId.get(newSubscription.upstreamSubscriptionId),
      ).toMatchObject({ status: 'active' });
    });

    // Only `active`/`trialing` hold the slot, so a payment-failed subscription
    // must not block the one replacing it — the partial unique index and
    // ACTIVE_SUBSCRIPTION_STATUSES have to agree on exactly which statuses do.
    it('lets a new subscription take the slot a past_due one does not hold', async () => {
      const spaceId = await createSpace();
      const pastDue = materializedSubscriptionBuilder()
        .with('status', 'past_due')
        .with('entitlements', null)
        .build();
      await materializeFromEvent({ spaceId, subscription: pastDue });

      const incoming = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', [
          parsedEntitlementBuilder().with('featureKey', 'safe_seats').build(),
        ])
        .build();

      await expect(
        materializeFromEvent({ spaceId, subscription: incoming }),
      ).resolves.toBe(true);

      const rows = await dataSource
        .getRepository(SpaceSubscription)
        .find({ where: { space: { id: spaceId } } });
      expect(
        rows.map((row) => [row.upstreamSubscriptionId, row.status]),
      ).toStrictEqual(
        expect.arrayContaining([
          [pastDue.upstreamSubscriptionId, 'past_due'],
          [incoming.upstreamSubscriptionId, 'active'],
        ]),
      );
    });

    // A single event speaks only for its own subscription: the others are none
    // of its business, however stale they look.
    it('leaves other active rows alone when the state comes from one event', async () => {
      const spaceId = await createSpace();
      const active = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', null)
        .build();
      await materializeFromEvent({ spaceId, subscription: active });

      const unrelated = materializedSubscriptionBuilder()
        .with('status', 'canceled')
        .with('entitlements', null)
        .build();
      await materializeFromEvent({ spaceId, subscription: unrelated });

      const rows = await dataSource
        .getRepository(SpaceSubscription)
        .find({ where: { space: { id: spaceId } } });
      expect(
        rows.map((row) => [row.upstreamSubscriptionId, row.status]),
      ).toStrictEqual(
        expect.arrayContaining([
          [active.upstreamSubscriptionId, 'active'],
          [unrelated.upstreamSubscriptionId, 'canceled'],
        ]),
      );
    });

    it('rejects an unknown workspace', async () => {
      await expect(
        materializeAuthoritative({
          spaceId: faker.number.int({ min: 100_000, max: 1_000_000 }),
          subscriptions: [materializedSubscriptionBuilder().build()],
        }),
      ).rejects.toThrow('Workspace not found.');
    });

    it('rejects a batch with more than one subscription carrying a package', async () => {
      const spaceId = await createSpace();

      await expect(
        materializeAuthoritative({
          spaceId,
          subscriptions: [
            materializedSubscriptionBuilder()
              .with('entitlements', [
                parsedEntitlementBuilder()
                  .with('featureKey', 'safe_seats')
                  .build(),
              ])
              .build(),
            materializedSubscriptionBuilder()
              .with('entitlements', [
                parsedEntitlementBuilder()
                  .with('featureKey', 'safe_seats')
                  .build(),
              ])
              .build(),
          ],
        }),
      ).rejects.toThrow('expected at most 1');
      // Rejected before any write.
      expect(await dataSource.getRepository(SpaceSubscription).count()).toBe(0);
    });
  });

  describe('event ordering', () => {
    const olderStamp = FIRST_STAMP;
    const newerStamp = new Date(FIRST_STAMP.getTime() + 10_000);

    it('stamps every row it writes with the event behind it', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', null)
        .build();

      await materializeFromEvent({
        spaceId,
        subscription: subscription,
        eventAt: newerStamp,
      });

      const [persisted] = await getSubscriptions();
      expect(persisted.lastEventAt).toStrictEqual(newerStamp);
    });

    // The subscription.updated-after-subscription.deleted case, at the write
    // boundary: the payload would resurrect the subscription and restore the
    // package the deletion took away.
    // A tie counts as not newer too: upstream stamps in whole seconds, so two
    // events of the same second are no proof of order.
    it.each([
      ['older than', olderStamp],
      ['equal to', newerStamp],
    ])(
      'skips, and reports, a payload stamped %s the materialized state',
      async (_, eventAt) => {
        const spaceId = await createSpace();
        const canceled = materializedSubscriptionBuilder()
          .with('status', 'canceled')
          .with('entitlements', null)
          .build();
        await materializeFromEvent({
          spaceId,
          subscription: canceled,
          eventAt: newerStamp,
        });

        await expect(
          materializeFromEvent({
            spaceId,
            subscription: {
              ...canceled,
              status: 'active',
              entitlements: [
                parsedEntitlementBuilder()
                  .with('featureKey', 'safe_seats')
                  .build(),
              ],
            },
            eventAt,
          }),
        ).resolves.toBe(false);

        const [persisted] = await getSubscriptions();
        expect(persisted).toMatchObject({
          status: 'canceled',
          lastEventAt: newerStamp,
        });
        expect(persisted.entitlements).toStrictEqual([]);
      },
    );

    it('applies re-fetched state an older event triggered, without lowering the mark', async () => {
      const spaceId = await createSpace();
      const subscription = materializedSubscriptionBuilder()
        .with('status', 'active')
        .with('entitlements', null)
        .build();
      await materializeFromEvent({
        spaceId,
        subscription: subscription,
        eventAt: newerStamp,
      });

      await materializeAuthoritative({
        spaceId,
        subscriptions: [{ ...subscription, status: 'canceled' }],
        triggerEventAt: olderStamp,
      });

      const [persisted] = await getSubscriptions();
      expect(persisted).toMatchObject({
        status: 'canceled',
        lastEventAt: newerStamp,
      });
    });

    // What a slow re-fetch looks like from inside the transaction: the caller
    // read the mark, prepared its state, and by the time it got the lock a
    // concurrent delivery had already written something newer.
    it('abandons a write whose observed mark moved while it was prepared', async () => {
      const spaceId = await createSpace();
      const canceled = materializedSubscriptionBuilder()
        .with('status', 'canceled')
        .with('entitlements', null)
        .build();
      await materializeFromEvent({
        spaceId,
        subscription: canceled,
        eventAt: newerStamp,
      });

      const outcome = await materializeAuthoritative({
        spaceId,
        subscriptions: [{ ...canceled, status: 'active' }],
        triggerEventAt: new Date(newerStamp.getTime() + 20_000),
        // Read before the concurrent write above landed.
        observedEventAt: olderStamp,
      });

      expect(outcome).toBe(false);
      const [persisted] = await getSubscriptions();
      expect(persisted).toMatchObject({
        status: 'canceled',
        lastEventAt: newerStamp,
      });
    });
  });

  describe('assertWithinQuota', () => {
    /** The static limit the service resolves from `spaces.maxSafesPerSpace`. */
    const STATIC_SEATS = testConfiguration.spaces.maxSafesPerSpace;

    function assertSeats(
      target: EntitlementsService,
      spaceId: number,
      delta: number,
    ): Promise<void> {
      return target.assertWithinQuota({
        spaceId,
        featureKey: 'safe_seats',
        delta,
      });
    }

    async function seatSubscription(args: {
      spaceId: number;
      quota: number | null;
      enabled?: boolean;
    }): Promise<void> {
      await materializeFromEvent({
        spaceId: args.spaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('planId', 'business')
          .with('entitlements', [
            {
              featureKey: 'safe_seats',
              enabled: args.enabled ?? true,
              quota: args.quota,
              value: null,
            },
          ])
          .build(),
      });
    }

    it('refuses to construct with no enforcement date configured', () => {
      // The date's format is guaranteed upstream — `configuration.ts` parses it
      // and `RootConfigurationSchema` rejects a non-ISO env value at boot. A
      // missing key must still fail loudly rather than enforce everywhere.
      expect(() => buildService(undefined)).toThrow(
        'No value set for key entitlements.enforcementStartsAt',
      );
    });

    it("applies the caller's static limit before the enforcement date", async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, STATIC_SEATS);
      // The plan would allow more; until the date, it does not decide.
      await seatSubscription({ spaceId, quota: STATIC_SEATS + 5 });

      await expect(assertSeats(service, spaceId, 1)).rejects.toMatchObject({
        status: HttpStatus.PAYMENT_REQUIRED,
        response: {
          code: QUOTA_EXCEEDED_ERROR_CODE,
          feature: 'safe_seats',
          quota: STATIC_SEATS,
          used: STATIC_SEATS,
          resetsAt: null,
        },
      });
    });

    it("takes the plan's quota from the enforcement date on", async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, STATIC_SEATS + 2);
      await seatSubscription({ spaceId, quota: STATIC_SEATS + 5 });

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).resolves.toBeUndefined();
    });

    it('rejects the whole batch when it would overshoot the quota', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 3);
      await seatSubscription({ spaceId, quota: 4 });

      await expect(
        assertSeats(enforcingService, spaceId, 2),
      ).rejects.toMatchObject({ response: { quota: 4, used: 3 } });
    });

    // The other flavour of metered: counted in `space_feature_usage` rather
    // than live from another module's table.
    async function sponsoredSubscription(args: {
      spaceId: number;
      quota: number | null;
      periodStart: Date;
      status?: ActiveSubscriptionStatus;
      // Adds the `paid_features_on_trial` row, enabled or not, when set.
      paidFeaturesOnTrial?: boolean;
    }): Promise<MaterializedSubscription> {
      const subscription = materializedSubscriptionBuilder()
        .with('status', args.status ?? 'active')
        .with('currentPeriodStart', args.periodStart)
        .with('entitlements', [
          parsedEntitlementBuilder()
            .with('featureKey', 'sponsored_transactions')
            .with('quota', args.quota)
            .build(),
          ...(args.paidFeaturesOnTrial === undefined
            ? []
            : [
                parsedEntitlementBuilder()
                  .with('featureKey', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
                  .with('enabled', args.paidFeaturesOnTrial)
                  .with('quota', null)
                  .build(),
              ]),
        ])
        .build();
      await materializeFromEvent({ spaceId: args.spaceId, subscription });
      return subscription;
    }

    function assertSponsored(spaceId: number, delta: number): Promise<void> {
      return enforcingService.assertWithinQuota({
        spaceId,
        featureKey: 'sponsored_transactions',
        delta,
      });
    }

    it('counts an event-metered feature from its period counter', async () => {
      const spaceId = await createSpace();
      const periodStart = faker.date.recent();
      const quota = faker.number.int({ min: 1, max: 10 });
      await sponsoredSubscription({ spaceId, quota, periodStart });
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: quota,
        periodStart,
      });

      await expect(assertSponsored(spaceId, 1)).rejects.toMatchObject({
        response: {
          code: QUOTA_EXCEEDED_ERROR_CODE,
          feature: 'sponsored_transactions',
          quota,
          used: quota,
        },
      });
    });

    it('admits an event-metered feature below its quota', async () => {
      const spaceId = await createSpace();
      const periodStart = faker.date.recent();
      const quota = faker.number.int({ min: 2, max: 10 });
      await sponsoredSubscription({ spaceId, quota, periodStart });
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: quota - 1,
        periodStart,
      });

      await expect(assertSponsored(spaceId, 1)).resolves.toBeUndefined();
    });

    it('refuses a trial whatever its package grants', async () => {
      const spaceId = await createSpace();
      await sponsoredSubscription({
        spaceId,
        quota: faker.number.int({ min: 1, max: 10 }),
        periodStart: faker.date.recent(),
        status: 'trialing',
      });

      await expect(assertSponsored(spaceId, 1)).rejects.toMatchObject({
        response: {
          code: QUOTA_EXCEEDED_ERROR_CODE,
          feature: 'sponsored_transactions',
          quota: 0,
          used: 0,
        },
      });
    });

    it('admits a trial flagged to keep paid features', async () => {
      const spaceId = await createSpace();
      await sponsoredSubscription({
        spaceId,
        quota: faker.number.int({ min: 1, max: 10 }),
        periodStart: faker.date.recent(),
        status: 'trialing',
        paidFeaturesOnTrial: true,
      });

      await expect(assertSponsored(spaceId, 1)).resolves.toBeUndefined();
    });

    it('refuses a trial whose flag is switched off', async () => {
      const spaceId = await createSpace();
      await sponsoredSubscription({
        spaceId,
        quota: faker.number.int({ min: 1, max: 10 }),
        periodStart: faker.date.recent(),
        status: 'trialing',
        paidFeaturesOnTrial: false,
      });

      await expect(assertSponsored(spaceId, 1)).rejects.toMatchObject({
        response: {
          code: QUOTA_EXCEEDED_ERROR_CODE,
          feature: 'sponsored_transactions',
          quota: 0,
          used: 0,
        },
      });
    });

    it('admits a trial as soon as it is paid', async () => {
      const spaceId = await createSpace();
      const trial = await sponsoredSubscription({
        spaceId,
        quota: faker.number.int({ min: 1, max: 10 }),
        periodStart: faker.date.past(),
        status: 'trialing',
      });
      // Caches the trial's grants, which the paid event must replace.
      await expect(assertSponsored(spaceId, 1)).rejects.toMatchObject({
        response: { code: QUOTA_EXCEEDED_ERROR_CODE, quota: 0 },
      });

      await materializeFromEvent({
        spaceId,
        subscription: {
          ...trial,
          status: 'active',
          currentPeriodStart: faker.date.recent(),
        },
      });

      await expect(assertSponsored(spaceId, 1)).resolves.toBeUndefined();
    });

    it('ignores a counter belonging to another period', async () => {
      const spaceId = await createSpace();
      const periodStart = faker.date.recent();
      const quota = faker.number.int({ min: 1, max: 10 });
      await sponsoredSubscription({ spaceId, quota, periodStart });
      // Spent in full, but in the window before this one.
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: quota,
        periodStart: faker.date.past(),
      });

      await expect(assertSponsored(spaceId, 1)).resolves.toBeUndefined();
    });

    it('blocks a space already over its seats, even asking for nothing', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 8);
      await seatSubscription({ spaceId, quota: 4 });

      await expect(
        assertSeats(enforcingService, spaceId, 0),
      ).rejects.toMatchObject({ response: { quota: 4, used: 8 } });
    });

    it('admits a space exactly at its limit consuming nothing', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 4);
      await seatSubscription({ spaceId, quota: 4 });

      // Adding a chain to a Safe it already holds takes no new seat.
      await expect(
        assertSeats(enforcingService, spaceId, 0),
      ).resolves.toBeUndefined();
      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).rejects.toMatchObject({ response: { quota: 4, used: 4 } });
    });

    it('grants nothing for a feature the plan switches off', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 20, enabled: false });

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).rejects.toMatchObject({ response: { quota: 0, used: 0 } });
    });

    it('falls back to the catalog Free quota with no subscription', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, FREE_SAFE_SEATS);

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).rejects.toMatchObject({
        response: { quota: FREE_SAFE_SEATS, used: FREE_SAFE_SEATS },
      });
    });

    it('never blocks on an unlimited quota', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 50);
      await seatSubscription({ spaceId, quota: null });

      await expect(
        assertSeats(enforcingService, spaceId, 10),
      ).resolves.toBeUndefined();
    });

    it('grants no seats for a feature the plan switches off', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 20, enabled: false });

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).rejects.toMatchObject({ response: { quota: 0, used: 0 } });
    });

    it('prepares a check that admits a count still fitting the plan', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 4 });

      const check = await enforcingService.prepareQuotaCheck({
        spaceId,
        featureKey: 'safe_seats',
      });

      // Pure from here on: safe inside a caller's locked transaction.
      expect(() => check({ used: 3, delta: 1 })).not.toThrow();
    });

    it('prepares a check that rejects the count the write measures', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 4 });

      const check = await enforcingService.prepareQuotaCheck({
        spaceId,
        featureKey: 'safe_seats',
      });

      expect(() => check({ used: 3, delta: 2 })).toThrow(
        expect.objectContaining({
          status: HttpStatus.PAYMENT_REQUIRED,
          response: expect.objectContaining({
            code: QUOTA_EXCEEDED_ERROR_CODE,
            quota: 4,
            used: 3,
          }),
        }),
      );
    });

    it('serves the grant from cache but counts usage live', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 4 });
      await addSafes(spaceId, 3);

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).resolves.toBeUndefined();

      // Cached grant, fresh count: the seat added in between is seen.
      await addSafes(spaceId, 1);
      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).rejects.toMatchObject({ response: { quota: 4, used: 4 } });
    });

    it('does not cache a grant computed before an invalidation landed', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 4 });
      const cacheDir = CacheRouter.getSpaceEntitlementsCacheDir(spaceId);
      fakeCacheService.clear();
      // Stands in for a materialization committing mid-computation: the key was
      // dropped after this read started, so writing back would re-poison it.
      await fakeCacheService.hSet(
        new CacheDir(`invalidationTimeMs:${cacheDir.key}`, ''),
        String(Date.now() + 60_000),
        60,
      );

      await assertSeats(enforcingService, spaceId, 1);

      await expect(fakeCacheService.hGet(cacheDir)).resolves.toBeNull();
    });

    it('recomputes a cached grant this version cannot read', async () => {
      const spaceId = await createSpace();
      await seatSubscription({ spaceId, quota: 4 });
      // The shape the previous version wrote: no `counter`. It outlives the
      // deploy that added the field, and a rolling one keeps writing it.
      await fakeCacheService.hSet(
        CacheRouter.getSpaceEntitlementsCacheDir(spaceId),
        JSON.stringify({ safe_seats: { quota: 1, resetsAt: null } }),
        60,
      );

      // Recomputed, so the plan's quota answers instead of a 500.
      await expect(
        assertSeats(enforcingService, spaceId, 4),
      ).resolves.toBeUndefined();
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        expect.stringContaining('Unreadable cached entitlements'),
      );
    });

    it('drops the cached grant when a new package is materialized', async () => {
      const spaceId = await createSpace();
      await addSafes(spaceId, 5);
      await seatSubscription({ spaceId, quota: 4 });

      await expect(
        assertSeats(enforcingService, spaceId, 0),
      ).rejects.toMatchObject({ response: { quota: 4 } });

      // An upgrade lands: the previous grant must not answer for it.
      await seatSubscription({ spaceId, quota: 20 });

      await expect(
        assertSeats(enforcingService, spaceId, 1),
      ).resolves.toBeUndefined();
    });
  });

  // A Binary feature's own gate: on or off, nothing to count
  describe('assertFeatureGranted', () => {
    function assertCopilotScans(spaceId: number): Promise<void> {
      return enforcingService.assertFeatureGranted({
        spaceId,
        featureKey: 'copilot_scans',
      });
    }

    it('rejects a Binary feature the plan does not grant, with no quota to report', async () => {
      const spaceId = await createSpace();

      await expect(assertCopilotScans(spaceId)).rejects.toMatchObject({
        response: {
          code: FEATURE_NOT_GRANTED_ERROR_CODE,
          feature: 'copilot_scans',
        },
      });
      expect(mockLoggingService.debug).toHaveBeenCalledWith(
        expect.objectContaining({
          type: LogType.FeatureNotGranted,
          spaceId,
          feature: 'copilot_scans',
        }),
      );
    });

    it('admits a Binary feature the plan grants, unlimited', async () => {
      const spaceId = await createSpace();
      await materializeFromEvent({
        spaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('entitlements', [
            {
              featureKey: 'copilot_scans',
              enabled: true,
              quota: null,
              value: null,
            },
          ])
          .build(),
      });

      await expect(assertCopilotScans(spaceId)).resolves.toBeUndefined();
    });

    it('denies a Binary feature missing from the catalog, with no static limit to fall back on', async () => {
      const spaceId = await createSpace();
      await dataSource.getRepository(Feature).delete({ key: 'copilot_scans' });

      await expect(assertCopilotScans(spaceId)).rejects.toMatchObject({
        response: {
          code: FEATURE_NOT_GRANTED_ERROR_CODE,
          feature: 'copilot_scans',
        },
      });
      expect(mockLoggingService.warn).toHaveBeenCalledWith(
        `Feature 'copilot_scans' has no catalog row; space ${spaceId} is denied`,
      );
    });

    it('throws FeatureNotGrantedError for workspace_notes when not granted', async () => {
      const spaceId = await createSpace();

      await expect(
        enforcingService.assertFeatureGranted({
          spaceId,
          featureKey: 'workspace_notes',
        }),
      ).rejects.toMatchObject({
        response: {
          code: FEATURE_NOT_GRANTED_ERROR_CODE,
          feature: 'workspace_notes',
        },
      });
    });

    describe('workspace_notes on a paid plan', () => {
      function assertNotes(spaceId: number): Promise<void> {
        return enforcingService.assertFeatureGranted({
          spaceId,
          featureKey: 'workspace_notes',
        });
      }

      it('admits an active subscription that carries no FEATURE_WORKSPACE_NOTES', async () => {
        const spaceId = await createSpace();
        await materializeFromEvent({
          spaceId,
          subscription: materializedSubscriptionBuilder()
            .with('status', 'active')
            .with('entitlements', [])
            .build(),
        });

        await expect(assertNotes(spaceId)).resolves.toBeUndefined();
      });

      it('admits a trialing subscription', async () => {
        const spaceId = await createSpace();
        await materializeFromEvent({
          spaceId,
          subscription: materializedSubscriptionBuilder()
            .with('status', 'trialing')
            .with('entitlements', [])
            .build(),
        });

        await expect(assertNotes(spaceId)).resolves.toBeUndefined();
      });

      it('rejects it when the subscription explicitly switches it off', async () => {
        const spaceId = await createSpace();
        await materializeFromEvent({
          spaceId,
          subscription: materializedSubscriptionBuilder()
            .with('status', 'active')
            .with('entitlements', [
              {
                featureKey: 'workspace_notes',
                enabled: false,
                quota: null,
                value: null,
              },
            ])
            .build(),
        });

        await expect(assertNotes(spaceId)).rejects.toMatchObject({
          response: { code: FEATURE_NOT_GRANTED_ERROR_CODE },
        });
      });

      it('rejects it once the subscription is canceled', async () => {
        const spaceId = await createSpace();
        await materializeFromEvent({
          spaceId,
          subscription: materializedSubscriptionBuilder()
            .with('status', 'canceled')
            .with('entitlements', null)
            .build(),
        });

        await expect(assertNotes(spaceId)).rejects.toMatchObject({
          response: { code: FEATURE_NOT_GRANTED_ERROR_CODE },
        });
      });

      it('does not grant the other binary features', async () => {
        const spaceId = await createSpace();
        await materializeFromEvent({
          spaceId,
          subscription: materializedSubscriptionBuilder()
            .with('status', 'active')
            .with('entitlements', [])
            .build(),
        });

        await expect(assertCopilotScans(spaceId)).rejects.toMatchObject({
          response: { code: FEATURE_NOT_GRANTED_ERROR_CODE },
        });
      });
    });
  });

  // What the relay path uses: one reserves and admits, the other gives back.
  describe('consumeQuota / refundQuota', () => {
    async function sponsoredPlan(args: {
      spaceId: number;
      quota: number | null;
      periodStart: Date;
    }): Promise<void> {
      // A monthly plan: a longer cycle would split into monthly windows.
      const currentPeriodEnd = new Date(args.periodStart);
      currentPeriodEnd.setUTCMonth(currentPeriodEnd.getUTCMonth() + 1);
      await materializeFromEvent({
        spaceId: args.spaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('currentPeriodStart', args.periodStart)
          .with('currentPeriodEnd', currentPeriodEnd)
          .with('entitlements', [
            {
              featureKey: 'sponsored_transactions',
              enabled: true,
              quota: args.quota,
              value: null,
            },
          ])
          .build(),
      });
    }

    /** The row itself, to see what a refund did to a period nothing reports. */
    async function usageOf(args: {
      spaceId: number;
      periodStart: Date;
    }): Promise<number> {
      const row = await dataSource.getRepository(SpaceFeatureUsage).findOne({
        where: {
          space: { id: args.spaceId },
          periodStart: args.periodStart,
        },
      });
      return row?.used ?? 0;
    }

    async function usedOf(spaceId: number): Promise<number | undefined> {
      const result = await service.resolveEntitlements(spaceId);
      const entitlement = result.entitlements.find(
        (candidate) => candidate.feature === 'sponsored_transactions',
      );
      return entitlement?.type === FeatureType.Metered
        ? entitlement.used
        : undefined;
    }

    function consume(spaceId: number, delta: number): Promise<ConsumedQuota> {
      return enforcingService.consumeQuota({
        spaceId,
        featureKey: 'sponsored_transactions',
        delta,
      });
    }

    it('spends the allowance and records it', async () => {
      const spaceId = await createSpace();
      const delta = faker.number.int({ min: 1, max: 5 });
      await sponsoredPlan({
        spaceId,
        quota: delta + 1,
        periodStart: faker.date.recent(),
      });

      await expect(consume(spaceId, delta)).resolves.toMatchObject({
        spaceId,
        delta,
      });

      await expect(usedOf(spaceId)).resolves.toBe(delta);
    });

    it('accumulates across calls', async () => {
      const spaceId = await createSpace();
      await sponsoredPlan({
        spaceId,
        quota: 2,
        periodStart: faker.date.recent(),
      });

      await consume(spaceId, 1);
      await consume(spaceId, 1);

      await expect(usedOf(spaceId)).resolves.toBe(2);
    });

    it('spends nothing when the allowance would be overshot', async () => {
      const spaceId = await createSpace();
      const quota = faker.number.int({ min: 1, max: 5 });
      await sponsoredPlan({
        spaceId,
        quota,
        periodStart: faker.date.recent(),
      });

      await expect(consume(spaceId, quota + 1)).rejects.toMatchObject({
        status: HttpStatus.PAYMENT_REQUIRED,
        response: {
          code: QUOTA_EXCEEDED_ERROR_CODE,
          feature: 'sponsored_transactions',
          quota,
          used: 0,
        },
      });
      // Rolled back with the rejection.
      await expect(usedOf(spaceId)).resolves.toBe(0);
    });

    it('gives back what was reserved but not used', async () => {
      const spaceId = await createSpace();
      const quota = faker.number.int({ min: 2, max: 5 });
      await sponsoredPlan({
        spaceId,
        quota,
        periodStart: faker.date.recent(),
      });
      const spent = await consume(spaceId, 1);

      await enforcingService.refundQuota(spent);

      await expect(usedOf(spaceId)).resolves.toBe(0);
    });

    it('gives it back to the period it charged, not the one now current', async () => {
      const spaceId = await createSpace();
      await sponsoredPlan({
        spaceId,
        quota: 1,
        periodStart: new Date('2026-08-01T00:00:00Z'),
      });
      const spent = await consume(spaceId, 1);

      // A webhook advances the billing cycle while the relay is in flight.
      await sponsoredPlan({
        spaceId,
        quota: 1,
        periodStart: new Date('2026-09-01T00:00:00Z'),
      });
      await enforcingService.refundQuota(spent);

      // The new period is untouched — a refund into it would read as -1 and
      // hand out a second submission against a quota of 1.
      await expect(usedOf(spaceId)).resolves.toBe(0);
      await expect(
        usageOf({ spaceId, periodStart: spent.period.periodStart }),
      ).resolves.toBe(0);
      await expect(consume(spaceId, 1)).resolves.toMatchObject({
        period: { periodStart: new Date('2026-09-01T00:00:00Z') },
      });
      await expect(consume(spaceId, 1)).rejects.toMatchObject({
        status: HttpStatus.PAYMENT_REQUIRED,
      });
    });

    it('records usage the plan does not cap', async () => {
      const spaceId = await createSpace();
      const delta = faker.number.int({ min: 1, max: 5 });
      await sponsoredPlan({
        spaceId,
        quota: null,
        periodStart: faker.date.recent(),
      });

      await consume(spaceId, delta);

      // Unlimited bills nothing, but the endpoint still reports consumption.
      await expect(usedOf(spaceId)).resolves.toBe(delta);
    });

    // This feature ignores the enforcement date in both directions.
    it('refuses a workspace on no plan, enforcement date or not', async () => {
      const spaceId = await createSpace();

      await expect(
        service.consumeQuota({
          spaceId,
          featureKey: 'sponsored_transactions',
          delta: 1,
        }),
      ).rejects.toMatchObject({
        status: HttpStatus.PAYMENT_REQUIRED,
        response: { feature: 'sponsored_transactions', quota: 0 },
      });
    });

    it('admits what a plan grants before the enforcement date', async () => {
      const spaceId = await createSpace();
      const delta = faker.number.int({ min: 1, max: 5 });
      await sponsoredPlan({
        spaceId,
        quota: delta,
        periodStart: faker.date.recent(),
      });

      // `service`, not `enforcingService`: a paying workspace must not wait
      // for a date that exists for someone else's grandfathering.
      await expect(
        service.consumeQuota({
          spaceId,
          featureKey: 'sponsored_transactions',
          delta,
        }),
      ).resolves.toMatchObject({ spaceId, delta });
    });
  });

  describe('getEntitlements', () => {
    it('returns the resolved entitlements for a member', async () => {
      const spaceId = await createSpace();
      const userId = await addActiveMember(spaceId);

      const result = await service.getEntitlements({
        spaceId,
        authPayload: authPayloadFor(userId),
      });

      expect(result.plan).toBeNull();
      expect(seatsOf(result)).toMatchObject({
        quota: FREE_SAFE_SEATS,
        used: 0,
      });
    });

    // The response is the published contract, so it carries the keys the
    // OpenAPI enum declares, not every row the catalog happens to hold.
    it('omits catalog features the contract does not publish', async () => {
      const spaceId = await createSpace();
      const userId = await addActiveMember(spaceId);

      const result = await service.getEntitlements({
        spaceId,
        authPayload: authPayloadFor(userId),
      });

      expect(
        result.entitlements.map((entitlement) => entitlement.feature),
      ).toStrictEqual([...FEATURE_KEYS]);
    });

    it('never publishes nor warns about the internal flag of a subscription', async () => {
      const spaceId = await createSpace();
      const userId = await addActiveMember(spaceId);
      await materializeAuthoritative({
        spaceId,
        subscriptions: [
          materializedSubscriptionBuilder()
            .with('status', 'trialing')
            .with('entitlements', [
              parsedEntitlementBuilder()
                .with('featureKey', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
                .with('enabled', true)
                .with('quota', null)
                .build(),
            ])
            .build(),
        ],
      });

      const result = await service.getEntitlements({
        spaceId,
        authPayload: authPayloadFor(userId),
      });

      expect(
        result.entitlements.map((entitlement) => entitlement.feature),
      ).not.toContain(PAID_FEATURES_ON_TRIAL_FEATURE_KEY);
      expect(mockLoggingService.warn).not.toHaveBeenCalledWith(
        expect.stringContaining(PAID_FEATURES_ON_TRIAL_FEATURE_KEY),
      );
    });

    it('rejects a non-member', async () => {
      const spaceId = await createSpace();
      const outsiderUserId = await dataSource
        .getRepository(User)
        .insert({ status: 'ACTIVE' })
        .then((inserted) => inserted.generatedMaps[0].id as number);

      await expect(
        service.getEntitlements({
          spaceId,
          authPayload: authPayloadFor(outsiderUserId),
        }),
      ).rejects.toThrow('User is not a member of this workspace');
    });
  });

  describe('monthly quota on a yearly plan', () => {
    const currentPeriodStart = new Date('2026-01-15T10:30:00Z');
    const currentPeriodEnd = new Date('2027-01-15T10:30:00Z');
    const februaryWindow = new Date('2026-02-15T10:30:00Z');
    const marchWindow = new Date('2026-03-15T10:30:00Z');

    beforeEach(() => {
      // Only `Date`: the Postgres driver relies on real timers.
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    async function annualPlan(spaceId: number, quota: number): Promise<void> {
      await materializeFromEvent({
        spaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('currentPeriodStart', currentPeriodStart)
          .with('currentPeriodEnd', currentPeriodEnd)
          .with('entitlements', [
            {
              featureKey: 'sponsored_transactions',
              enabled: true,
              quota,
              value: null,
            },
          ])
          .build(),
      });
    }

    it("shows only this month's usage and when the quota resets", async () => {
      const spaceId = await createSpace();
      const quota = faker.number.int({ min: 2, max: 10 });
      await annualPlan(spaceId, quota);
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: quota,
        periodStart: februaryWindow,
      });
      vi.setSystemTime(marchWindow);

      const result = await service.resolveEntitlements(spaceId);

      expect(
        result.entitlements.find(
          (entitlement) => entitlement.feature === 'sponsored_transactions',
        ),
      ).toMatchObject({
        used: 0,
        quota,
        resetsAt: new Date('2026-04-15T10:30:00Z'),
      });
      expect(result.plan?.cycleEndsAt).toStrictEqual(currentPeriodEnd);
    });

    it('allows usage again when a new quota month starts, even with cached limits', async () => {
      const spaceId = await createSpace();
      const quota = faker.number.int({ min: 1, max: 10 });
      await annualPlan(spaceId, quota);
      vi.setSystemTime(new Date('2026-03-15T10:29:59.999Z'));
      await recordUsage({
        spaceId,
        featureKey: 'sponsored_transactions',
        used: quota,
        periodStart: februaryWindow,
      });
      await expect(
        enforcingService.assertWithinQuota({
          spaceId,
          featureKey: 'sponsored_transactions',
          delta: 1,
        }),
      ).rejects.toMatchObject({ response: { quota, used: quota } });

      vi.setSystemTime(marchWindow);

      await expect(
        enforcingService.consumeQuota({
          spaceId,
          featureKey: 'sponsored_transactions',
          delta: 1,
        }),
      ).resolves.toMatchObject({
        period: { periodStart: marchWindow },
        delta: 1,
      });
      const usage = await dataSource.getRepository(SpaceFeatureUsage).find({
        where: { space: { id: spaceId } },
        order: { periodStart: 'ASC' },
      });
      expect(
        usage.map(({ periodStart, used }) => ({ periodStart, used })),
      ).toStrictEqual([
        { periodStart: februaryWindow, used: quota },
        { periodStart: marchWindow, used: 1 },
      ]);
    });
  });

  describe('getAllEntitlements', () => {
    it("keys each active workspace's entitlements by UUID, as getEntitlements returns them", async () => {
      const [subscribedSpaceId, freeSpaceId] = await Promise.all([
        createSpace(),
        createSpace(),
      ]);
      const userId = await addActiveMember(subscribedSpaceId);
      await joinSpace({ userId, spaceId: freeSpaceId, status: 'ACTIVE' });
      const purchasedSeats = parsedEntitlementBuilder()
        .with('featureKey', 'safe_seats')
        .build();
      await materializeFromEvent({
        spaceId: subscribedSpaceId,
        subscription: materializedSubscriptionBuilder()
          .with('status', 'active')
          .with('entitlements', [purchasedSeats])
          .build(),
      });
      const safeCount = faker.number.int({ min: 1, max: 3 });
      await addSafes(freeSpaceId, safeCount);
      await recordUsage({
        spaceId: freeSpaceId,
        featureKey: 'sponsored_transactions',
        used: faker.number.int({ min: 1, max: 10 }),
      });
      const authPayload = authPayloadFor(userId);
      const [subscribedSpaceUuid, freeSpaceUuid] = await Promise.all([
        spaceUuidOf(subscribedSpaceId),
        spaceUuidOf(freeSpaceId),
      ]);

      const result = await service.getAllEntitlements(authPayload);

      expect(result).toStrictEqual({
        [subscribedSpaceUuid]: await service.getEntitlements({
          spaceId: subscribedSpaceId,
          authPayload,
        }),
        [freeSpaceUuid]: await service.getEntitlements({
          spaceId: freeSpaceId,
          authPayload,
        }),
      });
      expect(seatsOf(result[subscribedSpaceUuid])).toMatchObject({
        quota: purchasedSeats.quota,
        used: 0,
      });
      expect(result[freeSpaceUuid].plan).toBeNull();
      expect(seatsOf(result[freeSpaceUuid])).toMatchObject({
        quota: FREE_SAFE_SEATS,
        used: safeCount,
      });
    });

    it('leaves out workspaces the caller is only invited to or not in', async () => {
      const [memberSpaceId, invitedSpaceId, otherSpaceId] = await Promise.all([
        createSpace(),
        createSpace(),
        createSpace(),
      ]);
      const userId = await addActiveMember(memberSpaceId);
      await joinSpace({ userId, spaceId: invitedSpaceId, status: 'INVITED' });
      await addActiveMember(otherSpaceId);

      const result = await service.getAllEntitlements(authPayloadFor(userId));

      expect(Object.keys(result)).toStrictEqual([
        await spaceUuidOf(memberSpaceId),
      ]);
    });

    it('returns an empty object for a caller with no active workspace', async () => {
      const userId = await dataSource
        .getRepository(User)
        .insert({ status: 'ACTIVE' })
        .then((inserted) => inserted.generatedMaps[0].id as number);
      await joinSpace({
        userId,
        spaceId: await createSpace(),
        status: 'INVITED',
      });

      await expect(
        service.getAllEntitlements(authPayloadFor(userId)),
      ).resolves.toStrictEqual({});
    });

    it('warns about unpublished features once for the whole request', async () => {
      const [spaceId, otherSpaceId] = await Promise.all([
        createSpace(),
        createSpace(),
      ]);
      const userId = await addActiveMember(spaceId);
      await joinSpace({ userId, spaceId: otherSpaceId, status: 'ACTIVE' });

      await service.getAllEntitlements(authPayloadFor(userId));

      expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith(
        `Features seeded but not published, omitted from the response: ${FEATURE_FIXTURES.map(
          ({ key }) => key,
        )
          .filter((key) => !(isFeatureKey(key) || isInternalFeatureKey(key)))
          .join(', ')}`,
      );
    });

    it('rejects an unauthenticated caller', async () => {
      await expect(
        service.getAllEntitlements(new AuthPayload()),
      ).rejects.toThrow(new UnauthorizedException('Not authenticated'));
    });
  });
});
