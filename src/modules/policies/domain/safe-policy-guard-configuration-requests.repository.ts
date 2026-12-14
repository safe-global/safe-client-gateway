// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type FindOptionsWhere, IsNull, Not } from 'typeorm';
import type { Address, Hex } from 'viem';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { PolicyConfigurationRequest } from '#/modules/policies/datasources/entities/policy-configuration-request.entity.db';
import {
  type NewPolicyConfigurationRequest,
  type StoredConfigurationRequest,
  StoredConfigurationRequestSchema,
} from '#/modules/policies/domain/entities/policy-configuration-request.entity';
import {
  type SafePolicyGuardConfiguration,
  SafePolicyGuardConfigurationSchema,
} from '#/modules/policies/domain/entities/safe-policy-guard-configuration.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import type { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';

@Injectable()
export class SafePolicyGuardConfigurationRequestsRepository
  implements ISafePolicyGuardConfigurationRequestsRepository
{
  public constructor(
    @Inject(PostgresDatabaseService)
    private readonly db: PostgresDatabaseService,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
  ) {}

  public async create(args: NewPolicyConfigurationRequest): Promise<void> {
    const safeTxHash = this.normalizeHash(args.safeTxHash);
    const safeAddressIndex = this.spaceEncryptionService.safeAddressIndex(
      args.safeAddress,
    );
    const [safeAddress, encryptedSafeTxHash] = await Promise.all([
      this.spaceEncryptionService.encryptSafeAddress(
        args.spaceId,
        args.safeAddress,
      ),
      this.spaceEncryptionService.encryptPolicyRequestSafeTxHash(
        args.spaceId,
        safeTxHash,
      ),
    ]);

    await this.db.transaction(async (manager) => {
      // Serialises writes per Space and Safe, so a concurrent re-submission
      // is stored once.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${args.spaceId}:${args.chainId}:${args.safeAddress}`,
      ]);
      const repository = manager.getRepository(PolicyConfigurationRequest);
      const match = this.transactionMatch({
        spaceId: args.spaceId,
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        safeAddressIndex,
        safeTxHash,
        root: args.root,
      });

      // Re-submitting a stored transaction and root is a no-op.
      if (await repository.existsBy(match)) {
        return;
      }
      await repository.insert({
        ...args,
        safeAddress: safeAddress as Address,
        safeAddressIndex,
        safeTxHash: encryptedSafeTxHash,
        safeTxHashIndex:
          this.spaceEncryptionService.policyRequestSafeTxHashIndex(safeTxHash),
      });
    });
  }

  public async exists(args: {
    spaceId: number;
    safe: SafeRef;
    safeTxHash: Hex;
    root: Hex;
  }): Promise<boolean> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    return await repository.existsBy(
      this.transactionMatch({
        spaceId: args.spaceId,
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        safeAddressIndex: this.spaceEncryptionService.safeAddressIndex(
          args.safe.address,
        ),
        safeTxHash: this.normalizeHash(args.safeTxHash),
        root: args.root,
      }),
    );
  }

  public async countBySpace(spaceId: number): Promise<number> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    return await repository.countBy({ spaceId });
  }

  /** The distinct roots stored for {@link args.safe} in one Space, without configurations. */
  public async findRootsBySafe(args: {
    spaceId: number;
    safe: SafeRef;
  }): Promise<Array<Hex>> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    const rows = await repository.find({
      select: { root: true },
      where: this.safeMatch({
        spaceId: args.spaceId,
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        safeAddressIndex: this.spaceEncryptionService.safeAddressIndex(
          args.safe.address,
        ),
      }),
    });
    return [...new Set(rows.map(({ root }) => HexSchema.parse(root)))];
  }

  /**
   * The configurations stored for {@link args.safes} in one Space, the first
   * request per root, oldest first, in one query matched like {@link create}
   * matches a Safe.
   */
  public async findBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<SafePolicyGuardConfiguration>> {
    if (args.safes.length === 0) {
      return [];
    }
    const safesByKey = this.safesByKey(args.safes);

    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    const rows = await repository.find({
      where: [...safesByKey.values()].map(({ safe, index }) =>
        this.safeMatch({
          spaceId: args.spaceId,
          chainId: safe.chainId,
          safeAddress: safe.address,
          safeAddressIndex: index,
        }),
      ),
      order: { createdAt: 'ASC', id: 'ASC' },
    });

    // Several transactions can request one root: the first seen stands for it.
    const firstPerRoot = new Map<string, PolicyConfigurationRequest>();
    for (const row of rows) {
      const key = `${this.rowKey(row)}:${row.root}`;
      if (!firstPerRoot.has(key)) {
        firstPerRoot.set(key, row);
      }
    }

    // The stored address may be ciphertext; report the one the caller asked for.
    return [...firstPerRoot.values()].flatMap((row) => {
      const match = safesByKey.get(this.rowKey(row));
      return match
        ? [
            SafePolicyGuardConfigurationSchema.parse({
              chainId: row.chainId,
              safeAddress: match.safe.address,
              root: row.root,
              configurations: row.configurations,
              createdAt: row.createdAt,
            }),
          ]
        : [];
    });
  }

  public async findTransactionsBySafes(args: {
    spaceId: number;
    safes: ReadonlyArray<SafeRef>;
  }): Promise<Array<StoredConfigurationRequest>> {
    if (args.safes.length === 0) {
      return [];
    }
    const safesByKey = this.safesByKey(args.safes);

    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    const rows = await repository.find({
      where: [...safesByKey.values()].map(({ safe, index }) => ({
        ...this.safeMatch({
          spaceId: args.spaceId,
          chainId: safe.chainId,
          safeAddress: safe.address,
          safeAddressIndex: index,
        }),
        safeTxHash: Not(IsNull()),
      })),
      order: { createdAt: 'ASC', id: 'ASC' },
    });

    const requests = await Promise.all(
      rows.map(async (row) => {
        const match = safesByKey.get(this.rowKey(row));
        if (!match || row.safeTxHash === null) {
          return null;
        }
        // Encrypted exactly when indexed; a plaintext row is read as stored.
        const safeTxHash =
          row.safeTxHashIndex === null
            ? row.safeTxHash
            : await this.spaceEncryptionService.decryptPolicyRequestSafeTxHash(
                args.spaceId,
                row.safeTxHash,
              );
        return StoredConfigurationRequestSchema.parse({
          chainId: row.chainId,
          safeAddress: match.safe.address,
          safeTxHash,
          root: row.root,
          configurations: row.configurations,
          createdAt: row.createdAt,
        });
      }),
    );
    return requests.filter((request) => request !== null);
  }

  /** Deletes the request stored under {@link args.root}, matched like {@link create}. */
  public async delete(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<void> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    await repository.delete({
      ...this.safeMatch({
        spaceId: args.spaceId,
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
        safeAddressIndex: this.spaceEncryptionService.safeAddressIndex(
          args.safe.address,
        ),
      }),
      root: args.root,
    });
  }

  /**
   * Matches the row of one transaction and root of a Safe, as stored by
   * {@link create}: the hash in plaintext without encryption, else its index.
   */
  private transactionMatch(args: {
    spaceId: number;
    chainId: string;
    safeAddress: Address;
    safeAddressIndex: string | null;
    safeTxHash: Hex;
    root: Hex;
  }): FindOptionsWhere<PolicyConfigurationRequest> {
    const safeTxHashIndex =
      this.spaceEncryptionService.policyRequestSafeTxHashIndex(args.safeTxHash);
    return {
      ...this.safeMatch(args),
      ...(safeTxHashIndex === null
        ? { safeTxHash: args.safeTxHash }
        : { safeTxHashIndex }),
      root: args.root,
    };
  }

  /** Keyed by chain and blind index (or plaintext address), as rows store it. */
  private safesByKey(
    safes: ReadonlyArray<SafeRef>,
  ): Map<string, { safe: SafeRef; index: string | null }> {
    return new Map(
      safes.map((safe) => {
        const index = this.spaceEncryptionService.safeAddressIndex(
          safe.address,
        );
        return [`${safe.chainId}:${index ?? safe.address}`, { safe, index }];
      }),
    );
  }

  /** The {@link safesByKey} key of the Safe a stored row belongs to. */
  private rowKey(row: PolicyConfigurationRequest): string {
    return `${row.chainId}:${row.safeAddressIndex ?? row.safeAddress}`;
  }

  private normalizeHash(safeTxHash: Hex): Hex {
    return `0x${safeTxHash.slice(2).toLowerCase()}`;
  }

  /**
   * Matches the rows of one Safe in one Space. Encryption disabled: the
   * address is plaintext and the index NULL. Otherwise only the blind index
   * can be compared.
   */
  private safeMatch(args: {
    spaceId: number;
    chainId: string;
    safeAddress: Address;
    safeAddressIndex: string | null;
  }): FindOptionsWhere<PolicyConfigurationRequest> {
    return args.safeAddressIndex === null
      ? {
          spaceId: args.spaceId,
          chainId: args.chainId,
          safeAddressIndex: IsNull(),
          safeAddress: args.safeAddress,
        }
      : {
          spaceId: args.spaceId,
          chainId: args.chainId,
          safeAddressIndex: args.safeAddressIndex,
        };
  }
}
