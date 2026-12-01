// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { NotFoundException } from '@nestjs/common';
import { type EntityManager, In, IsNull } from 'typeorm';
import { getAddress } from 'viem';
import type { Mock, MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import type { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { AddressBookItem as DbAddressBookItem } from '#/modules/spaces/datasources/address-books/entities/address-book-item.entity.db';
import { Space as DbSpace } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { AddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository';
import { addressBookItemBuilder } from '#/modules/spaces/domain/address-books/entities/__tests__/address-book-item.db.builder';
import { createMockSpaceAuditRepository } from '#/modules/spaces/domain/audit/__tests__/space-audit.repository.mock';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

describe('AddressBookItemsRepository', () => {
  const spaceId = faker.number.int({ min: 1, max: 100_000 });
  const spaceUuid = fakeUuid();
  const userId = faker.number.int({ min: 1, max: 100_000 });

  let configurationService: MockedObject<IConfigurationService>;
  let spaceAuditRepository: ReturnType<typeof createMockSpaceAuditRepository>;
  let spaceEncryptionService: ReturnType<
    typeof createMockSpaceEncryptionService
  >;
  let spacesRepository: MockedObject<ISpacesRepository>;
  let itemRepository: { findBy: Mock; count: Mock; insert: Mock; update: Mock };
  let entityManager: {
    getRepository: Mock;
    findBy: Mock;
    findOne: Mock;
    delete: Mock;
  };
  let db: MockedObject<PostgresDatabaseService>;
  let target: AddressBookItemsRepository;

  beforeEach(() => {
    vi.resetAllMocks();

    configurationService = {
      getOrThrow: vi.fn(),
      get: vi.fn(),
    } as MockedObject<IConfigurationService>;
    configurationService.getOrThrow.mockImplementation((key: string) => {
      if (key === 'spaces.addressBooks.maxItems') {
        return 100;
      }
      throw new Error(`Unexpected config key: ${key}`);
    });

    // Recreated after the reset so the passthrough implementations survive.
    spaceAuditRepository = createMockSpaceAuditRepository();
    spaceEncryptionService = createMockSpaceEncryptionService();

    itemRepository = {
      findBy: vi.fn().mockResolvedValue([]),
      count: vi.fn().mockResolvedValue(0),
      insert: vi.fn().mockResolvedValue({ identifiers: [] }),
      update: vi.fn(),
    };
    entityManager = {
      getRepository: vi.fn().mockReturnValue(itemRepository),
      findBy: vi.fn().mockResolvedValue([]),
      findOne: vi.fn(),
      delete: vi.fn(),
    };
    db = {
      getRepository: vi.fn().mockResolvedValue(itemRepository),
      transaction: vi.fn((fn: (em: unknown) => Promise<unknown>) =>
        fn(entityManager),
      ),
    } as MockedObject<PostgresDatabaseService>;
    spacesRepository = {
      findOneOrFail: vi
        .fn()
        .mockResolvedValue({ id: spaceId, uuid: spaceUuid }),
    } as MockedObject<ISpacesRepository>;

    target = new AddressBookItemsRepository(
      db,
      spacesRepository,
      configurationService,
      spaceAuditRepository,
      spaceEncryptionService,
    );
  });

  describe('findAllBySpaceId', () => {
    it('decrypts loaded items at the repository boundary', async () => {
      const rows = [{ address: 'kms:v1:a', name: 'kms:v1:n' }];
      itemRepository.findBy.mockResolvedValue(rows);
      const decrypted = [
        { address: getAddress(faker.finance.ethereumAddress()), name: 'Alice' },
      ];
      spaceEncryptionService.decryptAddressBookItems.mockResolvedValue(
        decrypted,
      );

      await expect(target.findAllBySpaceId(spaceId)).resolves.toStrictEqual(
        decrypted,
      );
      expect(
        spaceEncryptionService.decryptAddressBookItems,
      ).toHaveBeenCalledExactlyOnceWith(spaceId, rows);
    });
  });

  describe('upsertMany', () => {
    it('encrypts new items before insert and records the plaintext in the audit payload', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = 'Alice';
      const chainIds = ['1'];
      spaceEncryptionService.encryptAddressBookItem.mockResolvedValue({
        address: 'kms:v1:addr',
        name: 'kms:v1:name',
        addressIndex: 'idx',
      });

      await target.upsertMany({
        userId,
        spaceId,
        addressBookItems: [{ address, name, chainIds }],
      });

      expect(
        spaceEncryptionService.encryptAddressBookItem,
      ).toHaveBeenCalledExactlyOnceWith(spaceId, { address, name });
      expect(itemRepository.insert).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({
          address: 'kms:v1:addr',
          addressIndex: 'idx',
          name: 'kms:v1:name',
          chainIds,
          createdBy: userId,
          lastUpdatedBy: userId,
        }),
      ]);
      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        entityManager,
        expect.objectContaining({
          eventType: 'ADDRESS_BOOK_UPSERTED',
          payload: expect.objectContaining({
            created: [{ address, name }],
            updated: [],
          }),
        }),
      );
    });

    it('matches an existing encrypted row by blind index, re-encrypts, and audits the plaintext', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = 'New name';
      const chainIds = ['1'];
      spaceEncryptionService.itemAddressIndex.mockReturnValue('idx');
      itemRepository.findBy.mockResolvedValue([
        {
          id: 7,
          address: 'kms:v1:old',
          name: 'kms:v1:oldname',
          addressIndex: 'idx',
        },
      ]);
      spaceEncryptionService.encryptAddressBookItem.mockResolvedValue({
        address: 'kms:v1:addr',
        name: 'kms:v1:name',
        addressIndex: 'idx',
      });

      await target.upsertMany({
        userId,
        spaceId,
        addressBookItems: [{ address, name, chainIds }],
      });

      expect(itemRepository.findBy).toHaveBeenCalledWith({
        space: { id: spaceId },
        addressIndex: In(['idx']),
      });
      expect(itemRepository.update).toHaveBeenCalledExactlyOnceWith(
        7,
        expect.objectContaining({
          address: 'kms:v1:addr',
          addressIndex: 'idx',
          name: 'kms:v1:name',
          chainIds,
          lastUpdatedBy: userId,
        }),
      );
      expect(itemRepository.insert).not.toHaveBeenCalled();
      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        entityManager,
        expect.objectContaining({
          payload: expect.objectContaining({
            created: [],
            updated: [{ address, name }],
          }),
        }),
      );
    });

    it('inserts plaintext with a null index when encryption is disabled (passthrough)', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = 'Alice';
      const chainIds = ['1'];

      await target.upsertMany({
        userId,
        spaceId,
        addressBookItems: [{ address, name, chainIds }],
      });

      expect(itemRepository.insert).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({
          address,
          name,
          addressIndex: null,
          chainIds,
        }),
      ]);
    });

    it("reads the space through the caller's entity manager, taking no pooled connection", async () => {
      const { address, name, chainIds } = addressBookItemBuilder().build();
      entityManager.findOne.mockResolvedValue({ id: spaceId, uuid: spaceUuid });

      await target.upsertMany({
        userId,
        spaceId,
        addressBookItems: [{ address, name, chainIds }],
        entityManager: entityManager as unknown as EntityManager,
      });

      expect(entityManager.findOne).toHaveBeenCalledExactlyOnceWith(DbSpace, {
        where: { id: spaceId },
        select: { id: true, uuid: true },
      });
      expect(spacesRepository.findOneOrFail).not.toHaveBeenCalled();
      expect(db.getRepository).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        entityManager,
        expect.objectContaining({ spaceId, spaceUuid }),
      );
    });

    it("throws NotFoundException when the caller's entity manager finds no space", async () => {
      const { address, name, chainIds } = addressBookItemBuilder().build();
      entityManager.findOne.mockResolvedValue(null);

      await expect(
        target.upsertMany({
          userId,
          spaceId,
          addressBookItems: [{ address, name, chainIds }],
          entityManager: entityManager as unknown as EntityManager,
        }),
      ).rejects.toThrow(new NotFoundException('Workspace not found.'));
      expect(itemRepository.insert).not.toHaveBeenCalled();
      expect(spaceAuditRepository.record).not.toHaveBeenCalled();
    });
  });

  describe('findByAddresses', () => {
    it('loads only the rows matching the blind index and decrypts just those', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const addressIndex = faker.string.hexadecimal({ length: 64 });
      spaceEncryptionService.itemAddressIndex.mockReturnValue(addressIndex);
      const matching = {
        id: faker.number.int({ min: 1, max: 100_000 }),
        address: `kms:v1:${faker.string.alphanumeric(32)}`,
        name: `kms:v1:${faker.string.alphanumeric(32)}`,
        addressIndex,
      };
      const other = {
        ...matching,
        id: faker.number.int({ min: 1, max: 100_000 }),
        addressIndex: faker.string.hexadecimal({ length: 64 }),
      };
      itemRepository.findBy.mockResolvedValue([matching, other]);
      const decrypted = [
        addressBookItemBuilder().with('address', address).build(),
      ];
      spaceEncryptionService.decryptAddressBookItems.mockResolvedValue(
        decrypted,
      );

      const actual = await target.findByAddresses({
        spaceId,
        addresses: [address],
      });

      expect(itemRepository.findBy).toHaveBeenCalledExactlyOnceWith({
        space: { id: spaceId },
        addressIndex: In([addressIndex]),
      });
      expect(
        spaceEncryptionService.decryptAddressBookItems,
      ).toHaveBeenCalledExactlyOnceWith(spaceId, [matching]);
      expect(actual).toStrictEqual(decrypted);
    });

    it('matches plaintext rows by address when no blind-index key is configured', async () => {
      const [address, otherAddress] = [
        getAddress(faker.finance.ethereumAddress()),
        getAddress(faker.finance.ethereumAddress()),
      ];
      const matching = addressBookItemBuilder()
        .with('address', address)
        .build();
      itemRepository.findBy.mockResolvedValue([
        { ...matching, addressIndex: null },
      ]);

      const actual = await target.findByAddresses({
        spaceId,
        addresses: [address, otherAddress],
      });

      expect(itemRepository.findBy).toHaveBeenCalledExactlyOnceWith({
        space: { id: spaceId },
        addressIndex: IsNull(),
        address: In([address, otherAddress]),
      });
      expect(actual).toStrictEqual([{ ...matching, addressIndex: null }]);
    });

    it('queries nothing for no addresses', async () => {
      const actual = await target.findByAddresses({ spaceId, addresses: [] });

      expect(actual).toStrictEqual([]);
      expect(db.getRepository).not.toHaveBeenCalled();
      expect(
        spaceEncryptionService.decryptAddressBookItems,
      ).not.toHaveBeenCalled();
    });
  });

  describe('findItemIdsByAddresses', () => {
    it('matches encrypted rows by blind index and keys the ids by lowercased address', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const itemId = faker.number.int({ min: 1, max: 100_000 });
      const addressIndex = faker.string.hexadecimal({ length: 64 });
      spaceEncryptionService.itemAddressIndex.mockReturnValue(addressIndex);
      itemRepository.findBy.mockResolvedValue([
        {
          id: itemId,
          address: `kms:v1:${faker.string.alphanumeric(32)}`,
          addressIndex,
        },
      ]);

      const actual = await target.findItemIdsByAddresses({
        spaceId,
        addresses: [address],
      });

      expect(itemRepository.findBy).toHaveBeenCalledExactlyOnceWith({
        space: { id: spaceId },
        addressIndex: In([addressIndex]),
      });
      expect(actual).toStrictEqual(new Map([[address.toLowerCase(), itemId]]));
    });

    it('reads through the given entity manager', async () => {
      await target.findItemIdsByAddresses({
        spaceId,
        addresses: [getAddress(faker.finance.ethereumAddress())],
        entityManager: entityManager as unknown as EntityManager,
      });

      expect(entityManager.getRepository).toHaveBeenCalledExactlyOnceWith(
        DbAddressBookItem,
      );
      expect(db.getRepository).not.toHaveBeenCalled();
    });
  });

  describe('deleteByAddress', () => {
    it('deletes via the blind-index lookup and audits the decrypted values', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = 'Alice';
      spaceEncryptionService.itemAddressIndex.mockReturnValue('idx');

      const item = { id: 9, address: 'kms:v1:a', name: 'kms:v1:n' };
      const decrypted = [{ id: 9, address, name }];
      entityManager.findOne.mockResolvedValue(item);
      spaceEncryptionService.decryptAddressBookItems.mockResolvedValue(
        decrypted,
      );

      await target.deleteByAddress({ userId, spaceId, address });

      expect(entityManager.findOne).toHaveBeenCalledExactlyOnceWith(
        DbAddressBookItem,
        {
          where: { space: { id: spaceId }, addressIndex: 'idx' },
        },
      );
      expect(entityManager.delete).toHaveBeenCalledExactlyOnceWith(
        DbAddressBookItem,
        9,
      );
      expect(
        spaceEncryptionService.decryptAddressBookItems,
      ).toHaveBeenCalledExactlyOnceWith(spaceId, [item]);
      expect(spaceAuditRepository.record).toHaveBeenCalledExactlyOnceWith(
        entityManager,
        expect.objectContaining({
          eventType: 'ADDRESS_BOOK_DELETED',
          payload: { address, name },
        }),
      );
    });

    it('deletes via the plaintext arm alone when no blind-index key is configured', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      entityManager.findOne.mockResolvedValue({
        id: 9,
        address,
        name: 'Alice',
      });

      await target.deleteByAddress({ userId, spaceId, address });

      expect(entityManager.findOne).toHaveBeenCalledExactlyOnceWith(
        DbAddressBookItem,
        {
          where: { address, space: { id: spaceId }, addressIndex: IsNull() },
        },
      );
    });
  });
});
