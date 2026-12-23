// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { AuthServiceApi } from '#/modules/users/datasources/auth-service-api.service';
import {
  ProvisionedUserSchema,
  type ProvisionIdentity,
  ProvisionIdentitySchema,
} from '#/modules/users/domain/entities/provisioned-user.entity';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';

@Injectable()
export class UserProvisioningRepository implements IUserProvisioningRepository {
  private readonly isEnabled: boolean;

  constructor(
    private readonly authServiceApi: AuthServiceApi,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
  ) {
    this.isEnabled = this.configurationService.getOrThrow<boolean>(
      'features.authService',
    );
  }

  async provision(identity: ProvisionIdentity): Promise<UUID | null> {
    if (!this.isEnabled) {
      return null;
    }

    const user = await this.authServiceApi.provisionUser(
      ProvisionIdentitySchema.parse(identity),
    );
    return ProvisionedUserSchema.parse(user).userId;
  }
}
