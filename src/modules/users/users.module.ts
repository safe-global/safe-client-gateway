// SPDX-License-Identifier: FSL-1.1-MIT
import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { AuthModule } from '#/modules/auth/auth.module';
import { SiweModule } from '#/modules/siwe/siwe.module';
import { SpaceAuditModule } from '#/modules/spaces/domain/audit/space-audit.module';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { User } from '#/modules/users/datasources/entities/users.entity.db';
import { MemberEncryptionModule } from '#/modules/users/domain/members/member-encryption.module';
import { MembersRepository } from '#/modules/users/domain/members/members.repository';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { UserProvisioningRepositoryModule } from '#/modules/users/domain/user-provisioning-repository.module';
import { UsersRepositoryModule } from '#/modules/users/domain/users-repository.module';
import { AccountAuthorizationService } from '#/modules/users/routes/account-authorization.service';
import { UsersController } from '#/modules/users/routes/users.controller';
import { UsersService } from '#/modules/users/routes/users.service';
import { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { WalletsModule } from '#/modules/wallets/wallets.module';

@Module({
  imports: [
    UsersRepositoryModule,
    UserProvisioningRepositoryModule,
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([User, Member, Wallet]),
    forwardRef(() => AuthModule),
    SiweModule,
    forwardRef(() => SpacesModule),
    WalletsModule,
    MemberEncryptionModule,
    SpaceAuditModule,
  ],
  providers: [
    {
      provide: IMembersRepository,
      useClass: MembersRepository,
    },
    UsersService,
    AccountAuthorizationService,
  ],
  controllers: [UsersController],
  exports: [UsersRepositoryModule, IMembersRepository],
})
export class UsersModule {}
