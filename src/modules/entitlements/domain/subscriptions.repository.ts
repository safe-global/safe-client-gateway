// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type EntityManager, In } from 'typeorm';
import { z } from 'zod';
import { toSqlList } from '#/datasources/db/v2/entities/sql.utils';
import { getScopedRepository } from '#/datasources/db/v2/get-scoped-repository.util';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { SpaceSubscription } from '#/modules/entitlements/datasources/entities/space-subscription.entity.db';
import type { SubscriptionValues } from '#/modules/entitlements/domain/entities/space-subscription.entity';
import { ACTIVE_SUBSCRIPTION_STATUSES } from '#/modules/entitlements/domain/entitlements.constants';
import type {
  ISubscriptionsRepository,
  SpaceSubscriptionSummary,
} from '#/modules/entitlements/domain/subscriptions.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';

/**
 * Namespace of this module's transaction-scoped advisory locks, so a space id
 * is only ever compared against other entitlements-sync locks. The value is
 * arbitrary
 */
const SUBSCRIPTION_SYNC_LOCK_NAMESPACE = 1643;

const SpaceIdRowsSchema = z.array(z.object({ spaceId: z.number().int() }));

@Injectable()
export class SubscriptionsRepository implements ISubscriptionsRepository {
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
  ) {}

  public async getActiveSubscriptionBySpaceId(
    spaceId: Space['id'],
    entityManager?: EntityManager,
  ): Promise<SpaceSubscription | null> {
    const subscriptions = await this.getActiveSubscriptionsBySpaceIds(
      [spaceId],
      entityManager,
    );
    return subscriptions.get(spaceId) ?? null;
  }

  public async getActiveSubscriptionsBySpaceIds(
    spaceIds: Array<Space['id']>,
    entityManager?: EntityManager,
  ): Promise<Map<Space['id'], SpaceSubscription>> {
    if (spaceIds.length === 0) {
      return new Map();
    }
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
      entityManager,
    );
    const subscriptions = await repository.find({
      where: {
        space: In(spaceIds),
        status: In([...ACTIVE_SUBSCRIPTION_STATUSES]),
      },
      relations: { entitlements: { feature: true } },
      loadRelationIds: { relations: ['space'], disableMixedMap: true },
    });
    return new Map(
      subscriptions.flatMap((subscription) =>
        subscription.space
          ? [[subscription.space.id, subscription] as const]
          : [],
      ),
    );
  }

  public async findSpaceIdsWithActiveSubscription(): Promise<
    Array<Space['id']>
  > {
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
    );
    const rows = await repository
      .createQueryBuilder('subscription')
      .select('subscription.space_id', 'spaceId')
      .where('subscription.status IN (:...statuses)', {
        statuses: ACTIVE_SUBSCRIPTION_STATUSES,
      })
      .orderBy('subscription.space_id', 'ASC')
      .getRawMany<unknown>();
    return SpaceIdRowsSchema.parse(rows).map(({ spaceId }) => spaceId);
  }

  public async getSubscriptionSummary(
    spaceId: Space['id'],
  ): Promise<SpaceSubscriptionSummary> {
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
    );
    // `MAX` collapses the active rows, of which the partial unique index
    // allows at most one.
    const summary = await repository
      .createQueryBuilder('subscription')
      .select('COUNT(*) > 0', 'hasEverSubscribed')
      .addSelect(
        `MAX(CASE WHEN status IN (${toSqlList(ACTIVE_SUBSCRIPTION_STATUSES)}) THEN plan_id END)`,
        'activePlanId',
      )
      .where('space_id = :spaceId', { spaceId })
      .getRawOne<SpaceSubscriptionSummary>();
    return {
      hasEverSubscribed: summary?.hasEverSubscribed ?? false,
      activePlanId: summary?.activePlanId ?? null,
    };
  }

  public async upsertSubscription(
    args: {
      spaceId: Space['id'];
      upstreamSubscriptionId: string;
      values: SubscriptionValues;
    },
    entityManager?: EntityManager,
  ): Promise<number> {
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
      entityManager,
    );
    await repository.upsert(
      {
        ...args.values,
        upstreamSubscriptionId: args.upstreamSubscriptionId,
        space: { id: args.spaceId },
      },
      { conflictPaths: ['upstreamSubscriptionId'] },
    );
    // TypeORM's upsert() return value isn't reliably populated on the
    // conflict (update) path (see notifications.repository.ts for the same
    // workaround) — a follow-up read is the only reliable way to get the id.
    const subscription = await repository.findOneOrFail({
      where: { upstreamSubscriptionId: args.upstreamSubscriptionId },
      select: { id: true },
    });
    return subscription.id;
  }

  public async getLastEventAt(
    spaceId: Space['id'],
    entityManager?: EntityManager,
  ): Promise<Date | null> {
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
      entityManager,
    );
    // An aggregate rather than an ordered row read: it lets Postgres answer
    // from IDX_subscriptions_space_id_last_event_at with a single seek, so the
    // cost does not grow with the number of subscriptions the space has
    // accumulated. `MAX` ignores unstamped rows, so no NULL handling is needed.
    const newest = await repository
      .createQueryBuilder('subscription')
      .select('MAX(subscription.lastEventAt)', 'lastEventAt')
      .where('space_id = :spaceId', { spaceId })
      .getRawOne<{ lastEventAt: Date | null }>();
    return newest?.lastEventAt ?? null;
  }

  public async lockSpaceForSync(
    spaceId: Space['id'],
    entityManager: EntityManager,
  ): Promise<void> {
    // Two-int form on purpose: the single-int key space is global and shared
    // with locks taken elsewhere in the process — PostgresDatabaseMigrationHook
    // holds 132, which a space with that id would otherwise contend with.
    await entityManager.query('SELECT pg_advisory_xact_lock($1, $2)', [
      SUBSCRIPTION_SYNC_LOCK_NAMESPACE,
      spaceId,
    ]);
  }

  public async demoteActiveSubscriptions(
    args: {
      spaceId: Space['id'];
      exceptUpstreamSubscriptionId: string;
      lastEventAt: Date | null;
    },
    entityManager?: EntityManager,
  ): Promise<void> {
    const repository = await getScopedRepository(
      this.postgresDatabaseService,
      SpaceSubscription,
      entityManager,
    );
    await repository
      .createQueryBuilder()
      .update(SpaceSubscription)
      .set({ status: 'canceled', lastEventAt: args.lastEventAt })
      .where('space_id = :spaceId', { spaceId: args.spaceId })
      .andWhere('status IN (:...activeStatuses)', {
        activeStatuses: [...ACTIVE_SUBSCRIPTION_STATUSES],
      })
      .andWhere('upstream_subscription_id != :exceptUpstreamSubscriptionId', {
        exceptUpstreamSubscriptionId: args.exceptUpstreamSubscriptionId,
      })
      .execute();
  }
}
