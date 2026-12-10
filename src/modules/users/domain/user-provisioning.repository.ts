// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AuthServiceApi } from '#/modules/users/datasources/auth-service-api.service';
import {
  ProvisionedUserSchema,
  type ProvisionIdentity,
  ProvisionIdentitySchema,
} from '#/modules/users/domain/entities/provisioned-user.entity';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';

@Injectable()
export class UserProvisioningRepository implements IUserProvisioningRepository {
  constructor(private readonly authServiceApi: AuthServiceApi) {}

  async provision(identity: ProvisionIdentity): Promise<UUID> {
    const user = await this.authServiceApi.provisionUser(
      ProvisionIdentitySchema.parse(identity),
    );
    return ProvisionedUserSchema.parse(user).userId;
  }
}
