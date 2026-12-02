// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';
import { databaseAddressTransformer } from '#/domain/common/transformers/database-address.transformer';
import type { SpaceTransactionNote as DomainSpaceTransactionNote } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import { CHAIN_ID_MAXLENGTH } from '#/routes/common/constants';

/**
 * A Workspace note on one Safe transaction, one row per Space, chain and
 * safeTxHash.
 *
 * Uniqueness is split by encryption mode, as in `space_safes`. Rows are
 * immutable; a database trigger rejects every `UPDATE`.
 */
@Entity('space_transaction_notes')
@Index('UQ_STN_space_chain_hash_plain', ['spaceId', 'chainId', 'safeTxHash'], {
  unique: true,
  where: 'safe_tx_hash_index IS NULL',
})
@Index(
  'UQ_STN_space_chain_hashIndex',
  ['spaceId', 'chainId', 'safeTxHashIndex'],
  { unique: true, where: 'safe_tx_hash_index IS NOT NULL' },
)
@Index('IDX_STN_space_id', ['spaceId'])
export class SpaceTransactionNote
  // `safeAddress` and `safeTxHash` hold ciphertext, not the decrypted types.
  implements Omit<DomainSpaceTransactionNote, 'safeAddress' | 'safeTxHash'>
{
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'PK_STN_id' })
  public readonly id!: UUID;

  /** FK to `spaces`, cascading, declared in the migration. */
  @Column({ name: 'space_id', type: 'integer', update: false })
  public readonly spaceId!: number;

  @Column({
    name: 'chain_id',
    type: 'varchar',
    length: CHAIN_ID_MAXLENGTH,
    update: false,
  })
  public readonly chainId!: string;

  /** KMS ciphertext when encryption is enabled, else the plaintext address. */
  @Column({
    name: 'safe_address',
    type: 'text',
    transformer: databaseAddressTransformer,
    update: false,
  })
  public readonly safeAddress!: string;

  /** KMS ciphertext when encryption is enabled, else the lowercase hash. */
  @Column({ name: 'safe_tx_hash', type: 'text', update: false })
  public readonly safeTxHash!: string;

  /** Blind index of the lowercase hash; NULL when encryption is disabled. */
  @Column({
    name: 'safe_tx_hash_index',
    type: 'text',
    nullable: true,
    update: false,
  })
  public readonly safeTxHashIndex!: string | null;

  /** KMS ciphertext when encryption is enabled, else the plaintext note. */
  @Column({ type: 'text', update: false })
  public readonly note!: string;

  /** Author. No FK: the row outlives user deletion. */
  @Column({ name: 'created_by', type: 'integer', update: false })
  public readonly createdBy!: number;

  @Column({
    name: 'created_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
    insert: false,
  })
  public readonly createdAt!: Date;
}
