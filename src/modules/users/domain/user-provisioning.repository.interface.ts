// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import type { ProvisionIdentity } from '#/modules/users/domain/entities/provisioned-user.entity';

export const IUserProvisioningRepository = Symbol(
  'IUserProvisioningRepository',
);

export interface IUserProvisioningRepository {
  /**
   * Gets the safe-auth-service user id of {@link identity}, creating the
   * account there the first time the identity is seen. The same identity
   * always gives the same id.
   *
   * @returns The id in the dashed UUID form of `users.auth_user_id`, or `null`
   * without a call while `features.authService` is off.
   */
  provision(identity: ProvisionIdentity): Promise<UUID | null>;
}
