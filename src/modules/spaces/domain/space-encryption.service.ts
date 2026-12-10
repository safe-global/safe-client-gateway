// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { KmsEncryptionService } from '#/datasources/kms/kms-encryption.service';
import { normalizeTagNameKey } from '#/modules/spaces/domain/address-books/entities/address-book-tag.entity';
import type { SpaceSetupPayload } from '#/modules/spaces/domain/setup/entities/space-setup.entity';

/**
 * Space-scoped field-encryption policy for the spaces module: space names,
 * space Safes, address-book items/requests, and audit-log payloads.
 *
 * A thin wrapper over {@link KmsEncryptionService} that builds the
 * `{ spaceId }` encryption context, `{ spaceId, periodEnd }` for a month end,
 * so repositories never handle it directly.
 * All crypto mechanics and gating (enabled/disabled, plaintext passthrough
 * while disabled) live in {@link KmsEncryptionService}.
 */
@Injectable()
export class SpaceEncryptionService {
  constructor(
    @Inject(KmsEncryptionService)
    private readonly kmsEncryption: KmsEncryptionService,
  ) {}

  private context(spaceId: number): Record<string, string> {
    return { spaceId: String(spaceId) };
  }

  /**
   * The space scope plus the period, so a month end's payload cannot be
   * moved into another month's row of the same space.
   */
  private monthEndContext(
    spaceId: number,
    periodEnd: string,
  ): Record<string, string> {
    return { ...this.context(spaceId), periodEnd };
  }

  isEncrypted(value: string): boolean {
    return this.kmsEncryption.isEncrypted(value);
  }

  async encryptSpaceName(spaceId: number, name: string): Promise<string> {
    return await this.kmsEncryption.encrypt(name, this.context(spaceId));
  }

  async decryptSpaceName(spaceId: number, value: string): Promise<string> {
    return await this.kmsEncryption.decrypt(value, this.context(spaceId));
  }

  /**
   * Returns copies of the given spaces with `name` decrypted, each under its
   * own space-scoped context. The input is left untouched. Callers must load
   * both `id` and `name`.
   */
  async decryptSpaces<T extends { id: number; name: string }>(
    spaces: Array<T>,
  ): Promise<Array<T>> {
    return await Promise.all(
      spaces.map(async (space) => ({
        ...space,
        name: (await this.decryptSpaceName(space.id, space.name)) as T['name'],
      })),
    );
  }

  async encryptSafeAddress(spaceId: number, address: string): Promise<string> {
    return await this.kmsEncryption.encrypt(address, this.context(spaceId));
  }

  safeAddressIndex(address: string): string | null {
    return this.kmsEncryption.blindIndex(address);
  }

  /**
   * Returns copies of the given space Safes with `address` decrypted under
   * the owning space's context. The input is left untouched.
   */
  async decryptSpaceSafes<T extends { address: string }>(
    spaceId: number,
    safes: Array<T>,
  ): Promise<Array<T>> {
    return await Promise.all(
      safes.map(async (safe) => ({
        ...safe,
        address: await this.kmsEncryption.decrypt(
          safe.address,
          this.context(spaceId),
        ),
      })),
    );
  }

  async encryptAddressBookItem(
    spaceId: number,
    entry: { address: string; name: string },
  ): Promise<{ address: string; name: string; addressIndex: string | null }> {
    const [address, name] = await Promise.all([
      this.kmsEncryption.encrypt(entry.address, this.context(spaceId)),
      this.kmsEncryption.encrypt(entry.name, this.context(spaceId)),
    ]);
    return {
      address,
      name,
      addressIndex: this.itemAddressIndex(entry.address),
    };
  }

  itemAddressIndex(address: string): string | null {
    return this.kmsEncryption.blindIndex(address);
  }

  async decryptAddressBookItems<T extends { address: string; name: string }>(
    spaceId: number,
    items: Array<T>,
  ): Promise<Array<T>> {
    return await this.decryptEntries(spaceId, items);
  }

  async encryptAddressBookRequest(
    spaceId: number,
    entry: { address: string; name: string },
  ): Promise<{ address: string; name: string; addressIndex: string | null }> {
    const [address, name] = await Promise.all([
      this.kmsEncryption.encrypt(entry.address, this.context(spaceId)),
      this.kmsEncryption.encrypt(entry.name, this.context(spaceId)),
    ]);
    return {
      address,
      name,
      addressIndex: this.requestAddressIndex(entry.address),
    };
  }

  requestAddressIndex(address: string): string | null {
    return this.kmsEncryption.blindIndex(address);
  }

  async decryptAddressBookRequests<T extends { address: string; name: string }>(
    spaceId: number,
    requests: Array<T>,
  ): Promise<Array<T>> {
    return await this.decryptEntries(spaceId, requests);
  }

  async encryptTagName(spaceId: number, name: string): Promise<string> {
    return await this.kmsEncryption.encrypt(name, this.context(spaceId));
  }

  /**
   * Blind index of a tag name, scoped to the space so equal names in two
   * spaces never share a value. `blindIndex` trims and lowercases, which is
   * what makes tag names unique regardless of case. Without an index key
   * (environments where encryption was never configured) the name itself is
   * plaintext, so the normalised plaintext is used as the index.
   *
   * Precondition: staging and production run with ENCRYPTION_ENABLED=true,
   * which config validation ties to ENCRYPTION_INDEX_KEY, so every tag row
   * there is written with an HMAC index from the start. An environment that
   * adds a key after creating tags would need its tag indexes recomputed;
   * scripts/backfill-field-encryption.ts encrypts tag names but does not
   * recompute tag indexes.
   */
  tagNameIndex(spaceId: number, name: string): string {
    // `blindIndex` only trims the ends of the whole string, so the name part is normalised here
    const scoped = `${spaceId}:${normalizeTagNameKey(name)}`;
    return this.kmsEncryption.blindIndex(scoped) ?? scoped;
  }

  async decryptTagNames<T extends { name: string }>(
    spaceId: number,
    tags: Array<T>,
  ): Promise<Array<T>> {
    return await Promise.all(
      tags.map(async (tag) => ({
        ...tag,
        name: await this.kmsEncryption.decrypt(tag.name, this.context(spaceId)),
      })),
    );
  }

  /**
   * Encrypts the safeTxHash of a policy configuration request under the space
   * scope. The caller lowercases the hash first, so its index matches any
   * casing.
   */
  async encryptPolicyRequestSafeTxHash(
    spaceId: number,
    safeTxHash: string,
  ): Promise<string> {
    return await this.kmsEncryption.encrypt(safeTxHash, this.context(spaceId));
  }

  policyRequestSafeTxHashIndex(safeTxHash: string): string | null {
    return this.kmsEncryption.blindIndex(safeTxHash);
  }

  async decryptPolicyRequestSafeTxHash(
    spaceId: number,
    value: string,
  ): Promise<string> {
    return await this.kmsEncryption.decrypt(value, this.context(spaceId));
  }

  /**
   * Encrypts a Workspace transaction note's Safe address, safeTxHash and
   * text under the space scope, with a blind index for the hash. The caller
   * lowercases the hash first, so its index matches any casing.
   */
  async encryptTransactionNote(
    spaceId: number,
    note: { safeAddress: string; safeTxHash: string; note: string },
  ): Promise<{
    safeAddress: string;
    safeTxHash: string;
    safeTxHashIndex: string | null;
    note: string;
  }> {
    const [safeAddress, safeTxHash, text] = await Promise.all([
      this.kmsEncryption.encrypt(note.safeAddress, this.context(spaceId)),
      this.kmsEncryption.encrypt(note.safeTxHash, this.context(spaceId)),
      this.kmsEncryption.encrypt(note.note, this.context(spaceId)),
    ]);
    return {
      safeAddress,
      safeTxHash,
      safeTxHashIndex: this.transactionNoteHashIndex(note.safeTxHash),
      note: text,
    };
  }

  transactionNoteHashIndex(safeTxHash: string): string | null {
    return this.kmsEncryption.blindIndex(safeTxHash);
  }

  async decryptTransactionNoteSafeAddress(
    spaceId: number,
    value: string,
  ): Promise<string> {
    return await this.kmsEncryption.decrypt(value, this.context(spaceId));
  }

  async decryptTransactionNoteHash(
    spaceId: number,
    value: string,
  ): Promise<string> {
    return await this.kmsEncryption.decrypt(value, this.context(spaceId));
  }

  async decryptTransactionNoteText(
    spaceId: number,
    value: string,
  ): Promise<string> {
    return await this.kmsEncryption.decrypt(value, this.context(spaceId));
  }

  /**
   * Encrypts an entire audit payload as one blob: the payload is serialized to
   * JSON and encrypted under the row's space scope. Returns the plaintext JSON
   * unchanged when encryption is disabled ({@link KmsEncryptionService}).
   */
  async encryptAuditPayload(
    spaceId: number,
    payload: unknown,
  ): Promise<string> {
    return await this.encryptJson(spaceId, payload);
  }

  /**
   * Reverse of {@link encryptAuditPayload}: decrypts the blob under the row's
   * space scope and parses it back to the payload object. Plaintext JSON
   * (written while encryption was disabled) passes through unchanged inside
   * {@link KmsEncryptionService.decrypt}.
   */
  async decryptAuditPayload(
    spaceId: number,
    payload: string,
  ): Promise<unknown> {
    return await this.decryptJson(spaceId, payload);
  }

  /**
   * Encrypts a Workspace setup payload (Safes, contacts, invitee emails) as one
   * blob under the space scope, like {@link encryptAuditPayload}.
   */
  async encryptSetupPayload(
    spaceId: number,
    payload: SpaceSetupPayload,
  ): Promise<string> {
    return await this.encryptJson(spaceId, payload);
  }

  /** Reverse of {@link encryptSetupPayload}; the caller parses the result. */
  async decryptSetupPayload(
    spaceId: number,
    payload: string,
  ): Promise<unknown> {
    return await this.decryptJson(spaceId, payload);
  }

  /**
   * Encrypts the Safes and holdings of a month end as one blob under the
   * space scope and its period (`YYYY-MM-DD`, as the row stores it).
   */
  async encryptMonthEndPayload(
    spaceId: number,
    periodEnd: string,
    payload: unknown,
  ): Promise<string> {
    return await this.kmsEncryption.encrypt(
      JSON.stringify(payload),
      this.monthEndContext(spaceId, periodEnd),
    );
  }

  /**
   * Reverse of {@link encryptMonthEndPayload}; the caller parses the result.
   * A payload encrypted for another period fails like any other ciphertext
   * that does not authenticate.
   */
  async decryptMonthEndPayload(
    spaceId: number,
    periodEnd: string,
    payload: string,
  ): Promise<unknown> {
    const json = await this.kmsEncryption.decrypt(
      payload,
      this.monthEndContext(spaceId, periodEnd),
    );
    return JSON.parse(json);
  }

  private async encryptJson(spaceId: number, value: unknown): Promise<string> {
    return await this.kmsEncryption.encrypt(
      JSON.stringify(value),
      this.context(spaceId),
    );
  }

  private async decryptJson(spaceId: number, value: string): Promise<unknown> {
    const json = await this.kmsEncryption.decrypt(value, this.context(spaceId));
    return JSON.parse(json);
  }

  /** Decrypts the address+name members of a list of entries, per entry. */
  private async decryptEntries<T extends { address: string; name: string }>(
    spaceId: number,
    entries: Array<T>,
  ): Promise<Array<T>> {
    return await Promise.all(
      entries.map(async (entry) => {
        const [address, name] = await Promise.all([
          this.kmsEncryption.decrypt(entry.address, this.context(spaceId)),
          this.kmsEncryption.decrypt(entry.name, this.context(spaceId)),
        ]);
        return {
          ...entry,
          address,
          name,
        };
      }),
    );
  }
}
