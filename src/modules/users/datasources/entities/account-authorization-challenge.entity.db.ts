// SPDX-License-Identifier: FSL-1.1-MIT
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';
import type { AccountAuthorizationChallenge as DomainAccountAuthorizationChallenge } from '#/modules/users/domain/entities/account-authorization-challenge.entity';

@Entity('account_authorization_challenges')
@Index('IDX_account_authorization_challenges_expires_at', ['expiresAt'])
export class AccountAuthorizationChallenge
  implements DomainAccountAuthorizationChallenge
{
  @PrimaryColumn({ type: 'varchar', length: 64 })
  binding!: string;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
}
