// SPDX-License-Identifier: FSL-1.1-MIT

import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  type EntityManager,
  type FindOptionsRelations,
  type FindOptionsSelect,
  type FindOptionsWhere,
  In,
  IsNull,
} from 'typeorm';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { getEnumKey } from '#/domain/common/utils/enum';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import {
  SpaceAuditEventType,
  type SpaceUpdatedPayload,
} from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';
import { ISpaceAuditRepository } from '#/modules/spaces/domain/audit/space-audit.repository.interface';
import type { SpaceStatus } from '#/modules/spaces/domain/entities/space.entity';
import {
  type SpaceSettings,
  SpaceSettingsSchema,
  type SpaceSettingsUpdate,
} from '#/modules/spaces/domain/entities/space-settings.entity';
import { isSameFeatureSet } from '#/modules/spaces/domain/experimental-features.utils';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import {
  MemberRole,
  MemberStatus,
} from '#/modules/users/domain/entities/member.entity';
import { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';

const SettingsRowSchema = z
  .tuple([z.object({ settings: SpaceSettingsSchema })])
  .transform(([row]) => row);

@Injectable()
export class SpacesRepository implements ISpacesRepository {
  private readonly maxSpaceCreationsPerUser: number;

  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly postgresDatabaseService: PostgresDatabaseService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(ISpaceAuditRepository)
    private readonly spaceAuditRepository: ISpaceAuditRepository,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
    @Inject(MemberEncryptionService)
    private readonly memberEncryptionService: MemberEncryptionService,
  ) {
    this.maxSpaceCreationsPerUser =
      this.configurationService.getOrThrow<number>(
        'spaces.maxSpaceCreationsPerUser',
      );
  }

  public async create(args: {
    userId: number;
    name: string;
    status: keyof typeof SpaceStatus;
    entityManager?: EntityManager;
  }): Promise<Pick<Space, 'id' | 'uuid' | 'name'>> {
    const isLimited = await this.isLimited(args.userId);
    if (isLimited) {
      throw new ForbiddenException(
        'User has reached the maximum number of Workspaces.',
      );
    }

    const user = new User();
    user.id = args.userId;

    const space = new Space();
    space.status = args.status;
    space.name = args.name;

    // @todo Move to MembersRepository
    const member = new Member();
    member.name = `${space.name} creator`;
    member.role = getEnumKey(MemberRole, MemberRole.ADMIN);
    member.status = getEnumKey(MemberStatus, MemberStatus.ACTIVE);
    member.user = user;
    member.space = space;

    space.members = [member];

    const run = async (
      entityManager: EntityManager,
    ): Promise<Pick<Space, 'id' | 'uuid' | 'name'>> => {
      const insertResult = await entityManager.save(space);

      const encryptedName = await this.spaceEncryptionService.encryptSpaceName(
        insertResult.id,
        args.name,
      );
      if (encryptedName !== args.name) {
        await entityManager.update(Space, insertResult.id, {
          name: encryptedName,
        });
      }
      const encryptedMemberName =
        await this.memberEncryptionService.encryptName(
          insertResult.id,
          member.name,
        );
      if (encryptedMemberName !== member.name) {
        await entityManager.update(Member, insertResult.members[0].id, {
          name: encryptedMemberName,
        });
      }

      await this.spaceAuditRepository.record(entityManager, {
        spaceId: insertResult.id,
        spaceUuid: insertResult.uuid,
        eventType: SpaceAuditEventType.SPACE_CREATED,
        actorUserId: args.userId,
        payload: { name: args.name },
      });

      return {
        id: insertResult.id,
        uuid: insertResult.uuid,
        name: args.name,
      };
    };

    return await this.inTransaction(args.entityManager, run);
  }

  /** Runs `run` in the caller's transaction when given, else in its own. */
  private async inTransaction<T>(
    entityManager: EntityManager | undefined,
    run: (entityManager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return entityManager
      ? await run(entityManager)
      : await this.postgresDatabaseService.transaction(run);
  }

  public async findOneOrFail(
    args: Parameters<SpacesRepository['findOne']>[0],
  ): Promise<Space> {
    const space = await this.findOne(args);

    if (!space) {
      throw new NotFoundException('Workspace not found.');
    }

    return space;
  }

  public async findOne(args: {
    where: Array<FindOptionsWhere<Space>> | FindOptionsWhere<Space>;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Space | null> {
    const spaceRepository =
      await this.postgresDatabaseService.getRepository(Space);

    return await spaceRepository.findOne(args);
  }

  public async findOrFail(
    args: Parameters<SpacesRepository['find']>[0],
  ): Promise<Array<Space>> {
    const spaces = await this.find(args);

    if (spaces.length === 0) {
      throw new NotFoundException('Workspaces not found.');
    }

    return spaces;
  }

  public async find(args: {
    where: Array<FindOptionsWhere<Space>> | FindOptionsWhere<Space>;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Array<Space>> {
    const spaceRepository =
      await this.postgresDatabaseService.getRepository(Space);

    return await spaceRepository.find(args);
  }

  public async findByUserIdOrFail(
    args: Parameters<SpacesRepository['findByUserId']>[0],
  ): Promise<Array<Space>> {
    const spaces = await this.findByUserId(args);

    if (spaces.length === 0) {
      throw new NotFoundException(
        `Workspaces not found. UserId = ${args.userId}`,
      );
    }

    return spaces;
  }

  public async findByUserId(args: {
    userId: number;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Array<Space>> {
    const spaceRepository =
      await this.postgresDatabaseService.getRepository(Space);

    const memberRepository =
      await this.postgresDatabaseService.getRepository(Member);

    const members = await memberRepository.find({
      where: { user: { id: args.userId } },
      relations: { space: true },
    });
    const membersIds = members.map((member) => member.space.id);

    return await spaceRepository.find({
      select: args.select,
      where: {
        id: In(membersIds),
      },
      relations: args.relations,
    });
  }

  public async findOneByUserIdOrFail(
    args: Parameters<SpacesRepository['findByUserId']>[0],
  ): Promise<Space> {
    const space = await this.findOneByUserId(args);

    if (!space) {
      throw new NotFoundException(
        `Workspace not found. UserId = ${args.userId}`,
      );
    }

    return space;
  }

  public async findOneByUserId(args: {
    userId: number;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Space | null> {
    return await this.findOne({
      where: {
        members: { user: { id: args.userId } },
      },
      select: args.select,
      relations: args.relations,
    });
  }

  public async update(args: {
    id: Space['id'];
    updatePayload: Partial<
      Pick<Space, 'name' | 'status' | 'experimentalFeatures'>
    >;
    actorUserId: number;
    entityManager?: EntityManager;
  }): Promise<Pick<Space, 'uuid'>> {
    const run = async (
      entityManager: EntityManager,
    ): Promise<Pick<Space, 'uuid'>> => {
      // Old values are read inside the transaction to keep the diff exact.
      const current = await entityManager.findOne(Space, {
        where: { id: args.id },
        select: {
          id: true,
          uuid: true,
          name: true,
          status: true,
          experimentalFeatures: true,
        },
      });
      if (!current) {
        throw new NotFoundException('Workspace not found.');
      }

      const { name } = args.updatePayload;
      const currentName =
        name !== undefined
          ? await this.spaceEncryptionService.decryptSpaceName(
              args.id,
              current.name,
            )
          : current.name;
      const encryptedName =
        name !== undefined
          ? await this.spaceEncryptionService.encryptSpaceName(args.id, name)
          : undefined;

      await entityManager
        .createQueryBuilder()
        .update(Space)
        .set({
          ...args.updatePayload,
          ...(encryptedName !== undefined && { name: encryptedName }),
        })
        .where({ id: args.id })
        .execute();

      await this.recordSpaceUpdated(entityManager, {
        space: current,
        actorUserId: args.actorUserId,
        diff: this.diffSpaceUpdate({
          current,
          currentName,
          updatePayload: args.updatePayload,
        }),
      });

      return { uuid: current.uuid };
    };

    return await this.inTransaction(args.entityManager, run);
  }

  /** Records SPACE_UPDATED with the changed fields; a null diff records nothing. */
  private async recordSpaceUpdated(
    entityManager: EntityManager,
    args: {
      space: Pick<Space, 'id' | 'uuid'>;
      actorUserId: number;
      diff: SpaceUpdatedPayload | null;
    },
  ): Promise<void> {
    if (!args.diff) {
      return;
    }
    await this.spaceAuditRepository.record(entityManager, {
      spaceId: args.space.id,
      spaceUuid: args.space.uuid,
      eventType: SpaceAuditEventType.SPACE_UPDATED,
      actorUserId: args.actorUserId,
      payload: args.diff,
    });
  }

  /**
   * Changed `name`/`status`/`experimentalFeatures` fields of a space update, or `null` for a no-op.
   * Names are the plaintext values — the audit payload is encrypted as a whole
   * blob by the audit repository.
   */
  private diffSpaceUpdate(args: {
    current: Pick<Space, 'status' | 'experimentalFeatures'>;
    /** The stored name decrypted, for the plaintext comparison. */
    currentName: string;
    updatePayload: Partial<
      Pick<Space, 'name' | 'status' | 'experimentalFeatures'>
    >;
  }): SpaceUpdatedPayload | null {
    const { name, status } = args.updatePayload;
    const oldFields: SpaceUpdatedPayload['old'] = {};
    const newFields: SpaceUpdatedPayload['new'] = {};

    if (name !== undefined && name !== args.currentName) {
      oldFields.name = args.currentName;
      newFields.name = name;
    }
    if (status !== undefined && status !== args.current.status) {
      oldFields.status = args.current.status;
      newFields.status = status;
    }
    const { experimentalFeatures } = args.updatePayload;
    if (
      experimentalFeatures !== undefined &&
      !isSameFeatureSet(experimentalFeatures, args.current.experimentalFeatures)
    ) {
      oldFields.experimentalFeatures = args.current.experimentalFeatures;
      newFields.experimentalFeatures = experimentalFeatures;
    }

    return Object.keys(newFields).length > 0
      ? { old: oldFields, new: newFields }
      : null;
  }

  public async findSettingsById(id: Space['id']): Promise<SpaceSettings> {
    const space = await this.findOneOrFail({
      where: { id },
      select: { settings: true },
    });
    return space.settings;
  }

  public async updateSettings(args: {
    id: Space['id'];
    settings: SpaceSettingsUpdate;
    actorUserId: number;
  }): Promise<SpaceSettings> {
    return await this.postgresDatabaseService.transaction(
      async (entityManager) => {
        // Locked, so two concurrent changes each record the value they replaced.
        const current = await entityManager.findOne(Space, {
          where: { id: args.id },
          select: { id: true, uuid: true, settings: true },
          lock: { mode: 'pessimistic_write' },
        });
        if (!current) {
          throw new NotFoundException('Workspace not found.');
        }

        // Merged in SQL, so a concurrent write of another key is not lost.
        const result = await entityManager
          .createQueryBuilder()
          .update(Space)
          .set({ settings: () => `"settings" || CAST(:settings AS jsonb)` })
          .setParameter('settings', JSON.stringify(args.settings))
          .where({ id: args.id })
          .returning(['settings'])
          .execute();
        const updated = SettingsRowSchema.parse(result.raw).settings;

        await this.recordSpaceUpdated(entityManager, {
          space: current,
          actorUserId: args.actorUserId,
          diff:
            updated.currency === current.settings.currency
              ? null
              : {
                  old: { currency: current.settings.currency },
                  new: { currency: updated.currency },
                },
        });

        return updated;
      },
    );
  }

  public async findIdByUuid(uuid: Space['uuid']): Promise<Space['id']> {
    const space = await this.findOneOrFail({
      where: { uuid },
      select: { id: true },
    });
    return space.id;
  }

  // Resolves the internal numeric id to the client-facing UUID. Mappers hold a
  // numeric spaceId internally and use this to emit the UUID in responses.
  public async findUuidById(id: Space['id']): Promise<Space['uuid']> {
    const space = await this.findOneOrFail({
      where: { id },
      select: { uuid: true },
    });
    return space.uuid;
  }

  public async findCreatedAtById(id: Space['id']): Promise<Space['createdAt']> {
    const space = await this.findOneOrFail({
      where: { id },
      select: { createdAt: true },
    });
    return space.createdAt;
  }

  // @todo Add a soft delete method
  public async delete(args: {
    id: number;
    actorUserId: number;
  }): Promise<void> {
    await this.postgresDatabaseService.transaction(async (entityManager) => {
      const space = await entityManager.findOne(Space, {
        where: { id: args.id },
        select: { id: true, uuid: true, name: true },
      });
      if (!space) {
        throw new NotFoundException('Workspace not found.');
      }

      const name = await this.spaceEncryptionService.decryptSpaceName(
        space.id,
        space.name,
      );
      await this.spaceAuditRepository.record(entityManager, {
        spaceId: space.id,
        spaceUuid: space.uuid,
        eventType: SpaceAuditEventType.SPACE_DELETED,
        actorUserId: args.actorUserId,
        payload: { name },
      });

      await entityManager.delete(Space, space.id);
    });
  }

  /**
   * Determines if a user has reached the maximum number of spaces they can create.
   * If the user is member of a space that was not invited by anyone, they are considered to have created that space.
   */
  private async isLimited(userId: number): Promise<boolean> {
    const memberRepository =
      await this.postgresDatabaseService.getRepository(Member);
    const unInvitedMemberships = await memberRepository.find({
      where: { user: { id: userId }, invitedBy: IsNull() },
    });
    return unInvitedMemberships.length >= this.maxSpaceCreationsPerUser;
  }
}
