// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { KmsEncryptionService } from '#/datasources/kms/kms-encryption.service';
import { getPeriodEndBefore } from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

const fieldCryptoService = {
  isEncrypted: vi.fn(),
  encrypt: vi.fn(),
  decrypt: vi.fn(),
  blindIndex: vi.fn(),
} as MockedObject<KmsEncryptionService>;

/** A ciphertext-shaped value, as produced by {@link KmsEncryptionService}. */
const ciphertext = (): string => `kms:v1:${faker.string.alphanumeric(16)}`;

describe('SpaceEncryptionService', () => {
  let target: SpaceEncryptionService;
  const spaceId = faker.number.int({ min: 1, max: 100_000 });

  beforeEach(() => {
    vi.resetAllMocks();
    // Tagging fakes make the (value, context) wiring visible in outputs.
    fieldCryptoService.encrypt.mockImplementation((value, _ctx) =>
      Promise.resolve(`enc:${value}`),
    );
    fieldCryptoService.decrypt.mockImplementation((value, _ctx) =>
      Promise.resolve(`dec:${value}`),
    );
    fieldCryptoService.blindIndex.mockReturnValue('index-token');
    fieldCryptoService.isEncrypted.mockImplementation((value: string) =>
      value.startsWith('kms:'),
    );
    target = new SpaceEncryptionService(fieldCryptoService);
  });

  describe('isEncrypted', () => {
    it('delegates to KmsEncryptionService', () => {
      expect(target.isEncrypted(ciphertext())).toBe(true);
      expect(target.isEncrypted(faker.word.noun())).toBe(false);
      expect(fieldCryptoService.isEncrypted).toHaveBeenCalledTimes(2);
    });
  });

  describe('space name', () => {
    it('encryptSpaceName encrypts with a space scope', async () => {
      const name = faker.word.noun();

      await expect(target.encryptSpaceName(spaceId, name)).resolves.toBe(
        `enc:${name}`,
      );
      expect(fieldCryptoService.encrypt).toHaveBeenCalledExactlyOnceWith(name, {
        spaceId: String(spaceId),
      });
    });

    it('decryptSpaceName decrypts with a space scope', async () => {
      const value = ciphertext();

      await expect(target.decryptSpaceName(spaceId, value)).resolves.toBe(
        `dec:${value}`,
      );
      expect(fieldCryptoService.decrypt).toHaveBeenCalledExactlyOnceWith(
        value,
        {
          spaceId: String(spaceId),
        },
      );
    });

    it('decryptSpaces decrypts each space under its own id and leaves the input untouched', async () => {
      const spaces = [
        { id: faker.number.int({ min: 1, max: 100_000 }), name: ciphertext() },
        { id: faker.number.int({ min: 1, max: 100_000 }), name: ciphertext() },
      ];
      const originalName = spaces[0].name;

      const result = await target.decryptSpaces(spaces);

      expect(result).toStrictEqual([
        { id: spaces[0].id, name: `dec:${originalName}` },
        { id: spaces[1].id, name: `dec:${spaces[1].name}` },
      ]);
      expect(spaces[0].name).toBe(originalName);
      expect(fieldCryptoService.decrypt).toHaveBeenNthCalledWith(
        1,
        spaces[0].name,
        { spaceId: String(spaces[0].id) },
      );
      expect(fieldCryptoService.decrypt).toHaveBeenNthCalledWith(
        2,
        spaces[1].name,
        { spaceId: String(spaces[1].id) },
      );
    });
  });

  describe('space safe address', () => {
    it('encryptSafeAddress encrypts with a space scope', async () => {
      const address = getAddress(faker.finance.ethereumAddress());

      await expect(target.encryptSafeAddress(spaceId, address)).resolves.toBe(
        `enc:${address}`,
      );
      expect(fieldCryptoService.encrypt).toHaveBeenCalledExactlyOnceWith(
        address,
        { spaceId: String(spaceId) },
      );
    });

    it('safeAddressIndex computes the blind index over just the value', () => {
      const address = getAddress(faker.finance.ethereumAddress());

      expect(target.safeAddressIndex(address)).toBe('index-token');
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        address,
      );
    });

    it('safeAddressIndex returns null when no index key is configured', () => {
      fieldCryptoService.blindIndex.mockReturnValue(null);

      expect(
        target.safeAddressIndex(getAddress(faker.finance.ethereumAddress())),
      ).toBeNull();
    });

    it('decryptSpaceSafes decrypts each address under the space scope, leaving other members untouched', async () => {
      const safes = [
        { chainId: faker.string.numeric(), address: ciphertext() },
        { chainId: faker.string.numeric(), address: ciphertext() },
      ];

      const result = await target.decryptSpaceSafes(spaceId, safes);

      expect(result).toStrictEqual([
        { chainId: safes[0].chainId, address: `dec:${safes[0].address}` },
        { chainId: safes[1].chainId, address: `dec:${safes[1].address}` },
      ]);
      expect(fieldCryptoService.decrypt).toHaveBeenNthCalledWith(
        1,
        safes[0].address,
        { spaceId: String(spaceId) },
      );
      expect(fieldCryptoService.decrypt).toHaveBeenNthCalledWith(
        2,
        safes[1].address,
        { spaceId: String(spaceId) },
      );
    });
  });

  describe('space_address_book_items', () => {
    it('encryptAddressBookItem encrypts both members and computes the address index', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = faker.word.noun();

      const result = await target.encryptAddressBookItem(spaceId, {
        address,
        name,
      });

      expect(result).toStrictEqual({
        address: `enc:${address}`,
        name: `enc:${name}`,
        addressIndex: 'index-token',
      });
      expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(address, {
        spaceId: String(spaceId),
      });
      expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(name, {
        spaceId: String(spaceId),
      });
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        address,
      );
    });

    it('itemAddressIndex computes the blind index over just the value', () => {
      const address = getAddress(faker.finance.ethereumAddress());

      expect(target.itemAddressIndex(address)).toBe('index-token');
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        address,
      );
    });

    it('decryptAddressBookItems decrypts address and name per item', async () => {
      const items = [
        {
          address: ciphertext(),
          name: ciphertext(),
          chainIds: [faker.string.numeric()],
        },
      ];

      const result = await target.decryptAddressBookItems(spaceId, items);

      expect(result).toStrictEqual([
        {
          address: `dec:${items[0].address}`,
          name: `dec:${items[0].name}`,
          chainIds: items[0].chainIds,
        },
      ]);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledWith(
        items[0].address,
        {
          spaceId: String(spaceId),
        },
      );
      expect(fieldCryptoService.decrypt).toHaveBeenCalledWith(items[0].name, {
        spaceId: String(spaceId),
      });
    });
  });

  describe('address_book_requests', () => {
    it('encryptAddressBookRequest encrypts both members and computes the address index', async () => {
      const address = getAddress(faker.finance.ethereumAddress());
      const name = faker.word.noun();

      const result = await target.encryptAddressBookRequest(spaceId, {
        address,
        name,
      });

      expect(result).toStrictEqual({
        address: `enc:${address}`,
        name: `enc:${name}`,
        addressIndex: 'index-token',
      });
      expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(address, {
        spaceId: String(spaceId),
      });
      expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(name, {
        spaceId: String(spaceId),
      });
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        address,
      );
    });

    it('requestAddressIndex computes the blind index over just the value', () => {
      const address = getAddress(faker.finance.ethereumAddress());

      expect(target.requestAddressIndex(address)).toBe('index-token');
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        address,
      );
    });

    it('decryptAddressBookRequests decrypts address and name per request', async () => {
      const requests = [
        {
          address: ciphertext(),
          name: ciphertext(),
          status: faker.lorem.word(),
        },
      ];

      const result = await target.decryptAddressBookRequests(spaceId, requests);

      expect(result).toStrictEqual([
        {
          address: `dec:${requests[0].address}`,
          name: `dec:${requests[0].name}`,
          status: requests[0].status,
        },
      ]);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledWith(
        requests[0].address,
        { spaceId: String(spaceId) },
      );
      expect(fieldCryptoService.decrypt).toHaveBeenCalledWith(
        requests[0].name,
        {
          spaceId: String(spaceId),
        },
      );
    });
  });

  describe('audit payload', () => {
    it('encryptAuditPayload serializes and encrypts the whole payload under the space scope', async () => {
      const payload = {
        safes: [
          {
            chainId: faker.string.numeric(),
            address: faker.finance.ethereumAddress(),
          },
        ],
      };

      await expect(target.encryptAuditPayload(spaceId, payload)).resolves.toBe(
        `enc:${JSON.stringify(payload)}`,
      );
      expect(fieldCryptoService.encrypt).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify(payload),
        { spaceId: String(spaceId) },
      );
    });

    it('decryptAuditPayload decrypts and parses the whole payload under the space scope', async () => {
      const payload = {
        old: { name: faker.word.noun() },
        new: { name: faker.word.noun() },
      };
      const value = ciphertext();
      fieldCryptoService.decrypt.mockResolvedValue(JSON.stringify(payload));

      await expect(
        target.decryptAuditPayload(spaceId, value),
      ).resolves.toStrictEqual(payload);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledExactlyOnceWith(
        value,
        {
          spaceId: String(spaceId),
        },
      );
    });

    it('round-trips a payload through encrypt then decrypt', async () => {
      const payload = {
        targetUserId: faker.number.int({ min: 1, max: 100_000 }),
      };
      // Untag what the encrypt fake tagged, for a real round-trip.
      fieldCryptoService.decrypt.mockImplementation((value: string) =>
        Promise.resolve(value.replace(/^enc:/, '')),
      );

      const encrypted = await target.encryptAuditPayload(spaceId, payload);
      await expect(
        target.decryptAuditPayload(spaceId, encrypted),
      ).resolves.toStrictEqual(payload);
    });
  });

  describe('month end payload', () => {
    const periodEnd = getPeriodEndBefore(faker.date.past());

    it('encrypts the whole payload under the space scope and its period', async () => {
      const payload = { safes: [{ chainId: faker.string.numeric() }] };

      await expect(
        target.encryptMonthEndPayload(spaceId, periodEnd, payload),
      ).resolves.toBe(`enc:${JSON.stringify(payload)}`);
      expect(fieldCryptoService.encrypt).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify(payload),
        { spaceId: String(spaceId), periodEnd },
      );
    });

    it('decrypts the whole payload under the space scope and its period', async () => {
      const payload = { safes: [] };
      const value = ciphertext();
      fieldCryptoService.decrypt.mockResolvedValue(JSON.stringify(payload));

      await expect(
        target.decryptMonthEndPayload(spaceId, periodEnd, value),
      ).resolves.toStrictEqual(payload);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledExactlyOnceWith(
        value,
        { spaceId: String(spaceId), periodEnd },
      );
    });
  });

  describe('tag names', () => {
    it('encrypts a tag name under the space context', async () => {
      const name = faker.word.noun();

      await expect(target.encryptTagName(spaceId, name)).resolves.toBe(
        `enc:${name}`,
      );
      expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(name, {
        spaceId: String(spaceId),
      });
    });

    it('decrypts tag names under the space context', async () => {
      const tags = [
        { id: faker.number.int({ min: 1 }), name: faker.word.noun() },
      ];

      await expect(target.decryptTagNames(spaceId, tags)).resolves.toEqual([
        { id: tags[0].id, name: `dec:${tags[0].name}` },
      ]);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledWith(tags[0].name, {
        spaceId: String(spaceId),
      });
    });

    it('scopes the blind index to the space and normalises the name', () => {
      const name = faker.word.noun();

      expect(target.tagNameIndex(spaceId, ` ${name.toUpperCase()}  `)).toBe(
        'index-token',
      );
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledWith(
        `${spaceId}:${name.toLowerCase()}`,
      );
    });

    it('collapses inner runs of spaces, so names that render the same share an index', () => {
      fieldCryptoService.blindIndex.mockImplementation(
        (value: string) => `hmac:${value}`,
      );

      expect(target.tagNameIndex(spaceId, '  Vendor   Ops ')).toBe(
        target.tagNameIndex(spaceId, 'vendor ops'),
      );
      expect(target.tagNameIndex(spaceId, 'vendor ops')).toBe(
        `hmac:${spaceId}:vendor ops`,
      );
    });

    it('normalises the name as TagNameSchema does, invisible characters included', () => {
      const name = faker.word.noun();
      fieldCryptoService.blindIndex.mockImplementation(
        (value: string) => `hmac:${value}`,
      );

      expect(target.tagNameIndex(spaceId, `${name}\u200B`)).toBe(
        target.tagNameIndex(spaceId, name),
      );
    });

    it('falls back to the normalised plaintext when no index key is configured', () => {
      const name = faker.word.noun();
      fieldCryptoService.blindIndex.mockReturnValue(null);

      expect(target.tagNameIndex(spaceId, ` ${name.toUpperCase()}  `)).toBe(
        `${spaceId}:${name.toLowerCase()}`,
      );
    });
  });

  describe('policy configuration requests', () => {
    const safeTxHash = (): string =>
      faker.string.hexadecimal({ length: 64, casing: 'lower' });

    it('encryptPolicyRequestSafeTxHash encrypts the hash under the space scope', async () => {
      const hash = safeTxHash();

      await expect(
        target.encryptPolicyRequestSafeTxHash(spaceId, hash),
      ).resolves.toBe(`enc:${hash}`);
      expect(fieldCryptoService.encrypt).toHaveBeenCalledExactlyOnceWith(hash, {
        spaceId: String(spaceId),
      });
    });

    it('policyRequestSafeTxHashIndex computes the blind index over just the hash', () => {
      const hash = safeTxHash();

      expect(target.policyRequestSafeTxHashIndex(hash)).toBe('index-token');
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        hash,
      );
    });

    it('policyRequestSafeTxHashIndex is null when no index key is configured', () => {
      fieldCryptoService.blindIndex.mockReturnValue(null);

      expect(target.policyRequestSafeTxHashIndex(safeTxHash())).toBeNull();
    });

    it('decryptPolicyRequestSafeTxHash decrypts the hash under the space scope', async () => {
      const value = ciphertext();

      await expect(
        target.decryptPolicyRequestSafeTxHash(spaceId, value),
      ).resolves.toBe(`dec:${value}`);
      expect(fieldCryptoService.decrypt).toHaveBeenCalledExactlyOnceWith(
        value,
        { spaceId: String(spaceId) },
      );
    });
  });

  describe('transaction notes', () => {
    const transactionNote = (): {
      safeAddress: string;
      safeTxHash: string;
      note: string;
    } => ({
      safeAddress: getAddress(faker.finance.ethereumAddress()),
      safeTxHash: faker.string.hexadecimal({ length: 64, casing: 'lower' }),
      note: faker.lorem.sentence(),
    });

    it('encryptTransactionNote encrypts the address, hash and text under the space scope and indexes the hash', async () => {
      const note = transactionNote();

      await expect(
        target.encryptTransactionNote(spaceId, note),
      ).resolves.toStrictEqual({
        safeAddress: `enc:${note.safeAddress}`,
        safeTxHash: `enc:${note.safeTxHash}`,
        safeTxHashIndex: 'index-token',
        note: `enc:${note.note}`,
      });
      expect(fieldCryptoService.encrypt).toHaveBeenCalledTimes(3);
      for (const value of [note.safeAddress, note.safeTxHash, note.note]) {
        expect(fieldCryptoService.encrypt).toHaveBeenCalledWith(value, {
          spaceId: String(spaceId),
        });
      }
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        note.safeTxHash,
      );
    });

    it('encryptTransactionNote leaves the hash index null when no index key is configured', async () => {
      fieldCryptoService.blindIndex.mockReturnValue(null);

      await expect(
        target.encryptTransactionNote(spaceId, transactionNote()),
      ).resolves.toMatchObject({ safeTxHashIndex: null });
    });

    it('transactionNoteHashIndex computes the blind index over just the hash', () => {
      const { safeTxHash } = transactionNote();

      expect(target.transactionNoteHashIndex(safeTxHash)).toBe('index-token');
      expect(fieldCryptoService.blindIndex).toHaveBeenCalledExactlyOnceWith(
        safeTxHash,
      );
    });

    it.each([
      'decryptTransactionNoteSafeAddress',
      'decryptTransactionNoteHash',
      'decryptTransactionNoteText',
    ] as const)('%s decrypts under the space scope', async (method) => {
      const value = ciphertext();

      await expect(target[method](spaceId, value)).resolves.toBe(
        `dec:${value}`,
      );
      expect(fieldCryptoService.decrypt).toHaveBeenCalledExactlyOnceWith(
        value,
        { spaceId: String(spaceId) },
      );
    });
  });
});
