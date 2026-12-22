// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type FindOptionsWhere, IsNull } from 'typeorm';
import type { Address, Hex } from 'viem';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { PolicyConfigurationRequest } from '#/modules/policies/datasources/entities/policy-configuration-request.entity.db';
import type { NewPolicyConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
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
    const rows = await repository
      .createQueryBuilder('request')
      .select('request.root', 'root')
      .distinct(true)
      .where(this.safeRefMatch(args))
      .getRawMany<Pick<PolicyConfigurationRequest, 'root'>>();
    return rows.map(({ root }) => HexSchema.parse(root));
  }

  /**
   * The configurations stored under {@link args.root} for {@link args.safe} in
   * one Space, matched like {@link create} matches a Safe.
   */
  public async findByRoot(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<SafePolicyGuardConfiguration | null> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    const row = await repository.findOne({
      select: {
        chainId: true,
        root: true,
        configurations: true,
        createdAt: true,
      },
      where: { ...this.safeRefMatch(args), root: args.root },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    return row ? this.toConfiguration(row, args.safe) : null;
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
    // Keyed by chain and blind index (or plaintext address), as rows store it.
    const safesByKey = new Map(
      args.safes.map((safe) => {
        const index = this.spaceEncryptionService.safeAddressIndex(
          safe.address,
        );
        return [`${safe.chainId}:${index ?? safe.address}`, { safe, index }];
      }),
    );

    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    // Several transactions can request one root: the first stands for it.
    // The address is ciphertext under encryption, so Safes match by index.
    const firstPerRoot = repository
      .createQueryBuilder('first')
      .select('first.id')
      .distinctOn([
        'first.chainId',
        'COALESCE(first.safeAddressIndex, first.safeAddress)',
        'first.root',
      ])
      .where(
        [...safesByKey.values()].map(({ safe, index }) =>
          this.safeMatch({
            spaceId: args.spaceId,
            chainId: safe.chainId,
            safeAddress: safe.address,
            safeAddressIndex: index,
          }),
        ),
      )
      .orderBy('first.chainId')
      .addOrderBy('COALESCE(first.safeAddressIndex, first.safeAddress)')
      .addOrderBy('first.root')
      .addOrderBy('first.createdAt')
      .addOrderBy('first.id');
    const rows = await repository
      .createQueryBuilder('request')
      .select([
        'request.id',
        'request.chainId',
        'request.safeAddress',
        'request.safeAddressIndex',
        'request.root',
        'request.configurations',
        'request.createdAt',
      ])
      .where(`request.id IN (${firstPerRoot.getQuery()})`)
      .setParameters(firstPerRoot.getParameters())
      .orderBy('request.createdAt', 'ASC')
      .addOrderBy('request.id', 'ASC')
      .getMany();

    // The stored address may be ciphertext; report the one the caller asked for.
    return rows.flatMap((row) => {
      const match = safesByKey.get(
        `${row.chainId}:${row.safeAddressIndex ?? row.safeAddress}`,
      );
      return match ? [this.toConfiguration(row, match.safe)] : [];
    });
  }

  /** Deletes the request stored under {@link args.root}, matched like {@link create}. */
  public async delete(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<void> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    await repository.delete({ ...this.safeRefMatch(args), root: args.root });
  }

  /**
   * A stored row as the configurations of {@link safe}. The stored address
   * may be ciphertext, so the one the caller asked for is reported.
   */
  private toConfiguration(
    row: Pick<
      PolicyConfigurationRequest,
      'chainId' | 'root' | 'configurations' | 'createdAt'
    >,
    safe: SafeRef,
  ): SafePolicyGuardConfiguration {
    return SafePolicyGuardConfigurationSchema.parse({
      chainId: row.chainId,
      safeAddress: safe.address,
      root: row.root,
      configurations: row.configurations,
      createdAt: row.createdAt,
    });
  }

  /** Matches the rows of {@link args.safe} in one Space, see {@link safeMatch}. */
  private safeRefMatch(args: {
    spaceId: number;
    safe: SafeRef;
  }): FindOptionsWhere<PolicyConfigurationRequest> {
    return this.safeMatch({
      spaceId: args.spaceId,
      chainId: args.safe.chainId,
      safeAddress: args.safe.address,
      safeAddressIndex: this.spaceEncryptionService.safeAddressIndex(
        args.safe.address,
      ),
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
