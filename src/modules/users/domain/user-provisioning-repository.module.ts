// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { SafeInternalNetworkModule } from '#/datasources/network/safe-internal.network.module';
import { AuthServiceApi } from '#/modules/users/datasources/auth-service-api.service';
import { UserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository';
import { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';

/**
 * Standalone module for {@link IUserProvisioningRepository}: the
 * safe-auth-service client is the only provider wired to the Safe-internal
 * `NetworkService`, which no other provider of the users module may get.
 */
@Module({
  imports: [SafeInternalNetworkModule],
  providers: [
    AuthServiceApi,
    {
      provide: IUserProvisioningRepository,
      useClass: UserProvisioningRepository,
    },
  ],
  exports: [IUserProvisioningRepository],
})
export class UserProvisioningRepositoryModule {}
