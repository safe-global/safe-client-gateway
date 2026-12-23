// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { type FindOptionsWhere, IsNull } from 'typeorm';
import type { Address, Hex } from 'viem';
import { PostgresDatabaseService } from '#/datasources/db/v2/postgres-database.service';
import { PolicyConfigurationRequest } from '#/modules/policies/datasources/entities/policy-configuration-request.entity.db';
import type { PolicyConfigurationRequest as DomainPolicyConfigurationRequest } from '#/modules/policies/domain/entities/policy-configuration-request.entity';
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

  public async create(
    args: Omit<
      DomainPolicyConfigurationRequest,
      'id' | 'createdAt' | 'deletedAt'
    >,
  ): Promise<void> {
    const safeAddressIndex = this.spaceEncryptionService.safeAddressIndex(
      args.safeAddress,
    );
    const safeAddress = await this.spaceEncryptionService.encryptSafeAddress(
      args.spaceId,
      args.safeAddress,
    );

    await this.db.transaction(async (manager) => {
      // Serialises writes per Space and Safe, so a concurrent re-submission
      // is stored once.
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `${args.spaceId}:${args.chainId}:${args.safeAddress}`,
      ]);
      const repository = manager.getRepository(PolicyConfigurationRequest);
      const safe = this.safeMatch({ ...args, safeAddressIndex });

      // Re-submitting a stored root is a no-op.
      if (await repository.existsBy({ ...safe, root: args.root })) {
        return;
      }
      await repository.insert({
        ...args,
        safeAddress: safeAddress as Address,
        safeAddressIndex,
      });
    });
  }

  public async countBySpace(spaceId: number): Promise<number> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    return repository.countBy({ spaceId });
  }

  /** The roots stored for {@link args.safe} in one Space, without configurations. */
  public async findRootsBySafe(args: {
    spaceId: number;
    safe: SafeRef;
  }): Promise<Array<Hex>> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    const rows = await repository.find({
      select: { root: true },
      where: this.safeRefMatch(args),
    });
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
        deletedAt: true,
      },
      where: { ...this.safeRefMatch(args), root: args.root },
    });
    return row ? this.toConfiguration(row, args.safe) : null;
  }

  /**
   * The configurations stored for {@link args.safes} in one Space, oldest
   * first, in one query matched like {@link create} matches a Safe.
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
    const rows = await repository.find({
      where: [...safesByKey.values()].map(({ safe, index }) =>
        this.safeMatch({
          spaceId: args.spaceId,
          chainId: safe.chainId,
          safeAddress: safe.address,
          safeAddressIndex: index,
        }),
      ),
      order: { createdAt: 'ASC' },
    });

    return rows.flatMap((row) => {
      const match = safesByKey.get(
        `${row.chainId}:${row.safeAddressIndex ?? row.safeAddress}`,
      );
      return match ? [this.toConfiguration(row, match.safe)] : [];
    });
  }

  /** Marks the request stored under {@link args.root} as deleted, matched like {@link create}. */
  public async delete(args: {
    spaceId: number;
    safe: SafeRef;
    root: Hex;
  }): Promise<void> {
    const repository = await this.db.getRepository(PolicyConfigurationRequest);
    await repository.update(
      { ...this.safeRefMatch(args), root: args.root },
      { deletedAt: () => 'CURRENT_TIMESTAMP' },
    );
  }

  /**
   * A stored row as the configurations of {@link safe}. The stored address
   * may be ciphertext, so the one the caller asked for is reported.
   */
  private toConfiguration(
    row: Pick<
      PolicyConfigurationRequest,
      'chainId' | 'root' | 'configurations' | 'createdAt' | 'deletedAt'
    >,
    safe: SafeRef,
  ): SafePolicyGuardConfiguration {
    return SafePolicyGuardConfigurationSchema.parse({
      chainId: row.chainId,
      safeAddress: safe.address,
      root: row.root,
      configurations: row.configurations,
      createdAt: row.createdAt,
      deletedAt: row.deletedAt,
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
