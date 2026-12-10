// SPDX-License-Identifier: FSL-1.1-MIT
import type { MockedObject } from 'vitest';
import { normalizeTagNameKey } from '#/modules/spaces/domain/address-books/entities/address-book-tag.entity';
import type { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';

/**
 * A passthrough {@link SpaceEncryptionService} double reproducing
 * exactly how the real service behaves when field encryption is disabled —
 * the default everywhere outside production rollout: values pass through
 * unchanged, blind indexes are null (callers store/look up plaintext), and
 * KMS is never touched. Mirrors createMockUserEncryptionService.
 */
export function createMockSpaceEncryptionService(): MockedObject<SpaceEncryptionService> {
  return {
    isEncrypted: vi.fn((value: string) => value.startsWith('kms:')),
    encryptSpaceName: vi.fn((_spaceId: number, name: string) =>
      Promise.resolve(name),
    ),
    decryptSpaceName: vi.fn((_spaceId: number, value: string) =>
      Promise.resolve(value),
    ),
    decryptSpaces: vi.fn((spaces: Array<{ id: number; name: string }>) =>
      Promise.resolve(spaces),
    ),
    encryptSafeAddress: vi.fn((_spaceId: number, address: string) =>
      Promise.resolve(address),
    ),
    safeAddressIndex: vi.fn((_address: string) => null),
    decryptSpaceSafes: vi.fn(
      (_spaceId: number, safes: Array<{ address: string }>) =>
        Promise.resolve(safes),
    ),
    encryptAddressBookItem: vi.fn(
      (_spaceId: number, entry: { address: string; name: string }) =>
        Promise.resolve({ ...entry, addressIndex: null }),
    ),
    itemAddressIndex: vi.fn((_address: string) => null),
    decryptAddressBookItems: vi.fn(
      (_spaceId: number, items: Array<{ address: string; name: string }>) =>
        Promise.resolve(items),
    ),
    encryptAddressBookRequest: vi.fn(
      (_spaceId: number, entry: { address: string; name: string }) =>
        Promise.resolve({ ...entry, addressIndex: null }),
    ),
    requestAddressIndex: vi.fn((_address: string) => null),
    decryptAddressBookRequests: vi.fn(
      (_spaceId: number, requests: Array<{ address: string; name: string }>) =>
        Promise.resolve(requests),
    ),
    encryptAuditPayload: vi.fn((_spaceId: number, payload: unknown) =>
      Promise.resolve(JSON.stringify(payload)),
    ),
    decryptAuditPayload: vi.fn((_spaceId: number, payload: string) =>
      Promise.resolve(JSON.parse(payload)),
    ),
    encryptSetupPayload: vi.fn((_spaceId: number, payload: unknown) =>
      Promise.resolve(JSON.stringify(payload)),
    ),
    decryptSetupPayload: vi.fn((_spaceId: number, payload: string) =>
      Promise.resolve(JSON.parse(payload)),
    ),
    encryptMonthEndPayload: vi.fn(
      (_spaceId: number, _periodEnd: string, payload: unknown) =>
        Promise.resolve(JSON.stringify(payload)),
    ),
    decryptMonthEndPayload: vi.fn(
      (_spaceId: number, _periodEnd: string, payload: string) =>
        Promise.resolve(JSON.parse(payload)),
    ),
    encryptTagName: vi.fn((_spaceId: number, name: string) =>
      Promise.resolve(name),
    ),
    tagNameIndex: vi.fn(
      (spaceId: number, name: string) =>
        `${spaceId}:${normalizeTagNameKey(name)}`,
    ),
    decryptTagNames: vi.fn((_spaceId: number, tags: Array<{ name: string }>) =>
      Promise.resolve(tags),
    ),
    encryptPolicyRequestSafeTxHash: vi.fn(
      (_spaceId: number, safeTxHash: string) => Promise.resolve(safeTxHash),
    ),
    policyRequestSafeTxHashIndex: vi.fn((_safeTxHash: string) => null),
    decryptPolicyRequestSafeTxHash: vi.fn((_spaceId: number, value: string) =>
      Promise.resolve(value),
    ),
    encryptTransactionNote: vi.fn(
      (
        _spaceId: number,
        note: { safeAddress: string; safeTxHash: string; note: string },
      ) =>
        Promise.resolve({
          ...note,
          safeTxHashIndex: null,
        }),
    ),
    transactionNoteHashIndex: vi.fn((_safeTxHash: string) => null),
    decryptTransactionNoteSafeAddress: vi.fn(
      (_spaceId: number, value: string) => Promise.resolve(value),
    ),
    decryptTransactionNoteHash: vi.fn((_spaceId: number, value: string) =>
      Promise.resolve(value),
    ),
    decryptTransactionNoteText: vi.fn((_spaceId: number, value: string) =>
      Promise.resolve(value),
    ),
  } as MockedObject<SpaceEncryptionService>;
}
