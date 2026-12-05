// SPDX-License-Identifier: FSL-1.1-MIT

import { createHash, type UUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import type { ConfigService } from '@nestjs/config';
import { DataSource, type Repository } from 'typeorm';
import type { Hex } from 'viem';
import type { MockedObject } from 'vitest';
import configuration from '#/config/entities/__tests__/configuration';
import { postgresConfig } from '#/config/entities/postgres.config';
import { DatabaseMigrator } from '#/datasources/db/v2/database-migrator.service';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import type { ILoggingService } from '#/logging/logging.interface';
import { SpaceTransactionNote } from '#/modules/space-transaction-notes/datasources/entities/space-transaction-note.entity.db';
import { spaceTransactionNoteTargetBuilder } from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import { SpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import { SpaceAuditEventType } from '#/modules/spaces/domain/audit/entities/space-audit-event.entity';

const mockLoggingService = {
  debug: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

const CIPHERTEXT_PREFIX = 'kms:v1:';

describe('SpaceTransactionNotesRepository', () => {
  let postgresDatabaseService: PostgresDatabaseService;
  let encryptionService: ReturnType<typeof createMockSpaceEncryptionService>;
  let auditRepository: ReturnType<typeof createMockSpaceAuditRepository>;
  let repository: SpaceTransactionNotesRepository;
  let dbRepository: Repository<SpaceTransactionNote>;

  /** A real Space per test: `space_id` is a foreign key to `spaces`. */
  let space: { id: number; uuid: UUID };
  const testDatabaseName = faker.string.alpha({ length: 10, casing: 'lower' });
  const testConfiguration = configuration();

  const dataSource = new DataSource({
    ...postgresConfig({
      ...testConfiguration.db.connection.postgres,
      type: 'postgres',
      database: testDatabaseName,
    }),
    migrationsTableName: testConfiguration.db.orm.migrationsTableName,
    entities: [SpaceTransactionNote],
  });

  async function insertSpace(): Promise<{ id: number; uuid: UUID }> {
    const [inserted] = await postgresDatabaseService
      .getDataSource()
      .query(
        `INSERT INTO "spaces" ("name", "status") VALUES ($1, 1) RETURNING "id", "uuid"`,
        [faker.word.noun()],
      );
    return inserted;
  }

  /**
   * Makes the encryption double behave like KMS with encryption on: values
   * stored as `kms:v1:` ciphertext, and a case-sensitive blind index, so a
   * hash that is not lowercased before indexing no longer matches.
   */
  function simulateEncryption(): void {
    const encrypt = (value: string): string =>
      `${CIPHERTEXT_PREFIX}${Buffer.from(value).toString('base64url')}`;
    const decrypt = (value: string): Promise<string> =>
      Promise.resolve(
        Buffer.from(
          value.slice(CIPHERTEXT_PREFIX.length),
          'base64url',
        ).toString(),
      );
    const index = (value: string): string =>
      createHash('sha256').update(value).digest('hex');

    encryptionService.encryptTransactionNote.mockImplementation(
      (_spaceId, note) =>
        Promise.resolve({
          safeAddress: encrypt(note.safeAddress),
          safeTxHash: encrypt(note.safeTxHash),
          safeTxHashIndex: index(note.safeTxHash),
          note: encrypt(note.note),
        }),
    );
    encryptionService.transactionNoteHashIndex.mockImplementation(index);
    encryptionService.decryptTransactionNoteSafeAddress.mockImplementation(
      (_spaceId, value) => decrypt(value),
    );
    encryptionService.decryptTransactionNoteHash.mockImplementation(
      (_spaceId, value) => decrypt(value),
    );
    encryptionService.decryptTransactionNoteText.mockImplementation(
      (_spaceId, value) => decrypt(value),
    );
  }

  function upperCaseHash(hash: Hex): Hex {
    return `0x${hash.slice(2).toUpperCase()}`;
  }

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

    await new DatabaseMigrator(
      mockLoggingService,
      postgresDatabaseService,
      mockConfigService,
    ).migrate();

    dbRepository =
      await postgresDatabaseService.getRepository(SpaceTransactionNote);
  });

  beforeEach(async () => {
    encryptionService = createMockSpaceEncryptionService();
    auditRepository = createMockSpaceAuditRepository();
    repository = new SpaceTransactionNotesRepository(
      postgresDatabaseService,
      encryptionService,
      auditRepository,
    );
    space = await insertSpace();
  });

  afterEach(async () => {
    await postgresDatabaseService
      .getDataSource()
      .query(`TRUNCATE "space_transaction_notes"`);
  });

  afterAll(async () => {
    await postgresDatabaseService.destroyDatabaseConnection();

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
      .query(`DROP DATABASE IF EXISTS ${testDatabaseName}`);
    await testPostgresDatabaseService.destroyDatabaseConnection();
  });

  it('create then findByTransactions returns the note with text when withText is true', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    const note = faker.lorem.sentence();
    const createdBy = faker.number.int({ min: 1, max: 1000 });

    const created = await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy,
      note,
      target: target,
    });
    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: target.chainId,
      safeTxHashes: [target.safeTxHash],
      withText: true,
      withSafeAddress: true,
    });

    expect(found).toStrictEqual([
      {
        id: created.id,
        spaceId: space.id,
        chainId: target.chainId,
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
        note,
        createdBy,
        createdAt: created.createdAt,
      },
    ]);
    expect(created.createdAt).toBeInstanceOf(Date);
  });

  it('findByTransactions returns note: null and never calls decryptTransactionNoteText when withText is false', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: target,
    });

    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: target.chainId,
      safeTxHashes: [target.safeTxHash],
      withText: false,
      withSafeAddress: true,
    });

    expect(found).toHaveLength(1);
    expect(found[0].note).toBeNull();
    expect(encryptionService.decryptTransactionNoteText).not.toHaveBeenCalled();
  });

  it('findByTransactions returns safeAddress: null and never calls decryptTransactionNoteSafeAddress when withSafeAddress is false', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    const note = faker.lorem.sentence();
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note,
      target,
    });

    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: target.chainId,
      safeTxHashes: [target.safeTxHash],
      withText: true,
      withSafeAddress: false,
    });

    expect(found).toMatchObject([
      { safeAddress: null, safeTxHash: target.safeTxHash, note },
    ]);
    expect(
      encryptionService.decryptTransactionNoteSafeAddress,
    ).not.toHaveBeenCalled();
  });

  it.each([
    ['disabled', false],
    ['enabled', true],
  ])(
    'findByTransactions returns the note on each of several hashes, and none from another chain, with encryption %s',
    async (_, encrypted) => {
      if (encrypted) {
        simulateEncryption();
      }
      const first = spaceTransactionNoteTargetBuilder().build();
      const second = spaceTransactionNoteTargetBuilder()
        .with('chainId', first.chainId)
        .build();
      // The first hash again, but on another chain.
      const otherChain = { ...first, chainId: `${first.chainId}0` };
      const notes = new Map<Hex, string>();
      for (const target of [first, second, otherChain]) {
        const note = faker.lorem.sentence();
        await repository.create({
          spaceId: space.id,
          spaceUuid: space.uuid,
          createdBy: faker.number.int({ min: 1, max: 1000 }),
          note,
          target,
        });
        if (target.chainId === first.chainId) {
          notes.set(target.safeTxHash, note);
        }
      }

      const found = await repository.findByTransactions({
        spaceId: space.id,
        chainId: first.chainId,
        safeTxHashes: [first.safeTxHash, upperCaseHash(second.safeTxHash)],
        withText: true,
        withSafeAddress: true,
      });

      expect(
        found
          .map(({ chainId, safeAddress, safeTxHash, note }) => ({
            chainId,
            safeAddress,
            safeTxHash,
            note,
          }))
          .sort((a, b) => a.safeTxHash.localeCompare(b.safeTxHash)),
      ).toStrictEqual(
        [first, second]
          .map((target) => ({
            ...target,
            note: notes.get(target.safeTxHash),
          }))
          .sort((a, b) => a.safeTxHash.localeCompare(b.safeTxHash)),
      );
      await expect(dbRepository.count()).resolves.toBe(3);
    },
  );

  it('findByTransactions returns nothing for an empty list of hashes, rather than every note', async () => {
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: spaceTransactionNoteTargetBuilder().build(),
    });

    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: faker.string.numeric(),
      safeTxHashes: [],
      withText: true,
      withSafeAddress: true,
    });

    expect(found).toStrictEqual([]);
  });

  it('findByTransactions finds a note written with an upper-case safeTxHash when looked up in lower case', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: { ...target, safeTxHash: upperCaseHash(target.safeTxHash) },
    });

    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: target.chainId,
      safeTxHashes: [target.safeTxHash],
      withText: false,
      withSafeAddress: true,
    });

    expect(found.map(({ safeTxHash }) => safeTxHash)).toStrictEqual([
      target.safeTxHash,
    ]);
  });

  it('findByTransactions finds a note written with an upper-case safeTxHash when looked up in lower case, with encryption on', async () => {
    simulateEncryption();
    const target = spaceTransactionNoteTargetBuilder().build();
    const note = faker.lorem.sentence();
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note,
      target: { ...target, safeTxHash: upperCaseHash(target.safeTxHash) },
    });

    const found = await repository.findByTransactions({
      spaceId: space.id,
      chainId: target.chainId,
      safeTxHashes: [target.safeTxHash],
      withText: true,
      withSafeAddress: true,
    });

    expect(found).toMatchObject([
      {
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
        note,
      },
    ]);
    const [stored] = await dbRepository.find();
    expect(stored.safeTxHash.startsWith(CIPHERTEXT_PREFIX)).toBe(true);
    expect(stored.note.startsWith(CIPHERTEXT_PREFIX)).toBe(true);
    expect(stored.safeTxHashIndex).not.toBeNull();
  });

  it('create rejects a second note for the same space, chain and safeTxHash', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: target,
    });

    await expect(
      repository.create({
        spaceId: space.id,
        spaceUuid: space.uuid,
        createdBy: faker.number.int({ min: 1, max: 1000 }),
        note: faker.lorem.sentence(),
        target: { ...target, safeTxHash: upperCaseHash(target.safeTxHash) },
      }),
    ).rejects.toThrow(
      new UniqueConstraintError(
        'This transaction already has a Workspace note',
      ),
    );
    await expect(dbRepository.count()).resolves.toBe(1);
  });

  it('the same safeTxHash can carry one note in each of two spaces', async () => {
    const otherSpace = await insertSpace();
    const target = spaceTransactionNoteTargetBuilder().build();

    for (const { id, uuid } of [space, otherSpace]) {
      await repository.create({
        spaceId: id,
        spaceUuid: uuid,
        createdBy: faker.number.int({ min: 1, max: 1000 }),
        note: faker.lorem.sentence(),
        target: target,
      });
    }

    for (const { id } of [space, otherSpace]) {
      await expect(
        repository.findByTransactions({
          spaceId: id,
          chainId: target.chainId,
          safeTxHashes: [target.safeTxHash],
          withText: false,
          withSafeAddress: true,
        }),
      ).resolves.toMatchObject([{ spaceId: id }]);
    }
  });

  it('delete removes the note and records a TRANSACTION_NOTE_DELETED audit event with the decrypted target', async () => {
    simulateEncryption();
    const target = spaceTransactionNoteTargetBuilder().build();
    const createdBy = faker.number.int({ min: 1, max: 1000 });
    const created = await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy,
      note: faker.lorem.sentence(),
      target,
    });

    await repository.delete({
      spaceId: space.id,
      spaceUuid: space.uuid,
      actorUserId: createdBy,
      id: created.id,
    });

    await expect(dbRepository.count()).resolves.toBe(0);
    expect(auditRepository.record).toHaveBeenCalledWith(expect.anything(), {
      spaceId: space.id,
      spaceUuid: space.uuid,
      actorUserId: createdBy,
      eventType: SpaceAuditEventType.TRANSACTION_NOTE_DELETED,
      payload: {
        chainId: target.chainId,
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
      },
    });
  });

  it('delete leaves the notes of another space untouched', async () => {
    const otherSpace = await insertSpace();
    const created = await repository.create({
      spaceId: otherSpace.id,
      spaceUuid: otherSpace.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: spaceTransactionNoteTargetBuilder().build(),
    });

    await repository.delete({
      spaceId: space.id,
      spaceUuid: space.uuid,
      actorUserId: faker.number.int({ min: 1, max: 1000 }),
      id: created.id,
    });

    await expect(dbRepository.count()).resolves.toBe(1);
    expect(auditRepository.record).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: SpaceAuditEventType.TRANSACTION_NOTE_DELETED,
      }),
    );
  });

  it('create records a TRANSACTION_NOTE_CREATED audit event, without the note text', async () => {
    const target = spaceTransactionNoteTargetBuilder().build();
    const createdBy = faker.number.int({ min: 1, max: 1000 });

    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy,
      note: faker.lorem.sentence(),
      target,
    });

    expect(auditRepository.record).toHaveBeenCalledTimes(1);
    expect(auditRepository.record).toHaveBeenCalledWith(expect.anything(), {
      spaceId: space.id,
      spaceUuid: space.uuid,
      actorUserId: createdBy,
      eventType: SpaceAuditEventType.TRANSACTION_NOTE_CREATED,
      payload: {
        chainId: target.chainId,
        safeAddress: target.safeAddress,
        safeTxHash: target.safeTxHash,
      },
    });
  });

  it('deleting the space deletes its notes', async () => {
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: spaceTransactionNoteTargetBuilder().build(),
    });

    await postgresDatabaseService
      .getDataSource()
      .query(`DELETE FROM "spaces" WHERE "id" = $1`, [space.id]);

    await expect(dbRepository.count()).resolves.toBe(0);
  });

  it('an UPDATE on a note row is rejected by the trigger', async () => {
    await repository.create({
      spaceId: space.id,
      spaceUuid: space.uuid,
      createdBy: faker.number.int({ min: 1, max: 1000 }),
      note: faker.lorem.sentence(),
      target: spaceTransactionNoteTargetBuilder().build(),
    });

    await expect(
      postgresDatabaseService
        .getDataSource()
        .query(`UPDATE "space_transaction_notes" SET "note" = $1`, [
          faker.lorem.sentence(),
        ]),
    ).rejects.toThrow('space_transaction_notes rows are immutable');
  });
});
