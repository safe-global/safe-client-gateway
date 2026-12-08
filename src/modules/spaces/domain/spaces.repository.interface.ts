// SPDX-License-Identifier: FSL-1.1-MIT
import type {
  EntityManager,
  FindOptionsRelations,
  FindOptionsSelect,
  FindOptionsWhere,
} from 'typeorm';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import type { SpaceStatus } from '#/modules/spaces/domain/entities/space.entity';
import type {
  SpaceSettings,
  SpaceSettingsUpdate,
} from '#/modules/spaces/domain/entities/space-settings.entity';
import type { SpacesRepository } from '#/modules/spaces/domain/spaces.repository';
import type { User } from '#/modules/users/domain/entities/user.entity';

export const ISpacesRepository = Symbol('ISpacesRepository');

export interface ISpacesRepository {
  /** Runs in `entityManager`'s transaction when given, else in its own. */
  create(args: {
    userId: User['id'];
    name: string;
    status: keyof typeof SpaceStatus;
    entityManager?: EntityManager;
  }): Promise<Pick<Space, 'id' | 'uuid' | 'name'>>;

  findOneOrFail(
    args: Parameters<SpacesRepository['findOne']>[0],
  ): Promise<Space>;

  findOne(args: {
    where: Array<FindOptionsWhere<Space>> | FindOptionsWhere<Space>;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Space | null>;

  findOrFail(
    args: Parameters<SpacesRepository['find']>[0],
  ): Promise<Array<Space>>;

  find(args: {
    where: Array<FindOptionsWhere<Space>> | FindOptionsWhere<Space>;
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Array<Space>>;

  findByUserIdOrFail(
    args: Parameters<SpacesRepository['findByUserId']>[0],
  ): Promise<Array<Space>>;

  findByUserId(args: {
    userId: User['id'];
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Array<Space>>;

  findOneByUserIdOrFail(
    args: Parameters<SpacesRepository['findByUserId']>[0],
  ): Promise<Space>;

  findOneByUserId(args: {
    userId: User['id'];
    select?: FindOptionsSelect<Space>;
    relations?: FindOptionsRelations<Space>;
  }): Promise<Space | null>;

  update(args: {
    id: Space['id'];
    updatePayload: Partial<
      Pick<Space, 'name' | 'status' | 'experimentalFeatures'>
    >;
    actorUserId: number;
    /** Runs in this transaction when given, else in its own. */
    entityManager?: EntityManager;
  }): Promise<Pick<Space, 'uuid'>>;

  /**
   * Reads the settings of a Workspace.
   *
   * @param id - The Workspace ID
   * @returns The stored settings, with the default of every unset key
   * @throws {NotFoundException} When the Workspace does not exist
   */
  findSettingsById(id: Space['id']): Promise<SpaceSettings>;

  /**
   * Merges `settings` into the stored settings. A changed currency is
   * recorded as SPACE_UPDATED in the same transaction.
   *
   * @param args.id - The Workspace ID
   * @param args.settings - The keys to change; absent keys keep their value
   * @param args.actorUserId - The admin who changes them, for the audit log
   * @returns The settings after the merge
   * @throws {NotFoundException} When the Workspace does not exist
   */
  updateSettings(args: {
    id: Space['id'];
    settings: SpaceSettingsUpdate;
    actorUserId: number;
  }): Promise<SpaceSettings>;

  findIdByUuid(uuid: Space['uuid']): Promise<Space['id']>;

  // Resolves the internal numeric id to the client-facing UUID for response mapping.
  findUuidById(id: Space['id']): Promise<Space['uuid']>;

  // The enforcement rules compare this against the go-live date.
  findCreatedAtById(id: Space['id']): Promise<Space['createdAt']>;

  delete(args: { id: number; actorUserId: number }): Promise<void>;
}
