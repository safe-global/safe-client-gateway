// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import {
  Column,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { databaseEnumTransformer } from '#/domain/common/utils/enum';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import {
  type User as DomainUser,
  UserStatus,
} from '#/modules/users/domain/entities/user.entity';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import type { EmailAddress } from '#/validation/entities/schemas/email-address.schema';

@Entity('users')
export class User implements DomainUser {
  @PrimaryGeneratedColumn({ primaryKeyConstraintName: 'PK_id' })
  id!: number;

  // Postgres enums are string therefore we use integer
  @Index('idx_user_status')
  @Column({
    type: 'integer',
    transformer: databaseEnumTransformer(UserStatus),
  })
  status!: keyof typeof UserStatus;

  @Index('idx_users_ext_user_id', {
    unique: true,
    where: '"ext_user_id" IS NOT NULL',
  })
  @Column({
    name: 'ext_user_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  extUserId!: string | null;

  @Index('idx_users_email', {
    unique: true,
    where: '"email_index" IS NULL',
  })
  @Column({
    name: 'email',
    type: 'text',
    nullable: true,
  })
  email!: EmailAddress | null;

  @Index('idx_users_email_index', {
    unique: true,
    where: '"email_index" IS NOT NULL',
  })
  @Column({
    name: 'email_index',
    type: 'text',
    nullable: true,
  })
  emailIndex?: string | null;

  /** The user's id in safe-auth-service. */
  @Index('idx_users_auth_user_id', {
    unique: true,
    where: '"auth_user_id" IS NOT NULL',
  })
  @Column({
    name: 'auth_user_id',
    type: 'uuid',
    nullable: true,
  })
  authUserId!: UUID | null;

  @OneToMany(
    () => Wallet,
    (wallet: Wallet) => wallet.id,
    {
      onDelete: 'CASCADE',
    },
  )
  wallets!: Array<Wallet>;

  @Column({
    name: 'created_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
  })
  createdAt!: Date;

  @Column({
    name: 'updated_at',
    type: 'timestamp with time zone',
    default: () => 'CURRENT_TIMESTAMP',
    update: false,
  })
  updatedAt!: Date;

  @OneToMany(
    () => Member,
    (member: Member) => member.user,
  )
  members!: Array<Member>;
}
