// SPDX-License-Identifier: FSL-1.1-MIT

import { forwardRef, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { PostgresDatabaseModuleV2 } from '#/datasources/db/v2/postgres-database.module';
import { KmsEncryptionModule } from '#/datasources/kms/kms-encryption.module';
import { AuthModule } from '#/modules/auth/auth.module';
import { EntitlementsModule } from '#/modules/entitlements/entitlements.module';
import { AddressBookItem } from '#/modules/spaces/datasources/address-books/entities/address-book-item.entity.db';
import { AddressBookItemTag } from '#/modules/spaces/datasources/address-books/entities/address-book-item-tag.entity.db';
import { AddressBookRequest } from '#/modules/spaces/datasources/address-books/entities/address-book-request.entity.db';
import { AddressBookTag } from '#/modules/spaces/datasources/address-books/entities/address-book-tag.entity.db';
import { SpaceSafe } from '#/modules/spaces/datasources/safes/entities/space-safes.entity.db';
import { SpaceSetup } from '#/modules/spaces/datasources/setup/entities/space-setup.entity.db';
import { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { AddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository';
import { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import { AddressBookRequestsRepository } from '#/modules/spaces/domain/address-books/address-book-requests.repository';
import { IAddressBookRequestsRepository } from '#/modules/spaces/domain/address-books/address-book-requests.repository.interface';
import { AddressBookTagsRepository } from '#/modules/spaces/domain/address-books/address-book-tags.repository';
import { IAddressBookTagsRepository } from '#/modules/spaces/domain/address-books/address-book-tags.repository.interface';
import { SpaceAuditModule } from '#/modules/spaces/domain/audit/space-audit.module';
import { SpaceSafesRepositoryModule } from '#/modules/spaces/domain/safes/space-safes-repository.module';
import { ISpaceSetupApplier } from '#/modules/spaces/domain/setup/space-setup-applier.interface';
import { SpaceSetupsRepository } from '#/modules/spaces/domain/setup/space-setups.repository';
import { ISpaceSetupsRepository } from '#/modules/spaces/domain/setup/space-setups.repository.interface';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { SpacesRepository } from '#/modules/spaces/domain/spaces.repository';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { AddressBookRequestsController } from '#/modules/spaces/routes/address-books/address-book-requests.controller';
import { AddressBookRequestsService } from '#/modules/spaces/routes/address-books/address-book-requests.service';
import { AddressBooksController } from '#/modules/spaces/routes/address-books/address-books.controller';
import { AddressBooksService } from '#/modules/spaces/routes/address-books/address-books.service';
import { SpaceAuditController } from '#/modules/spaces/routes/audit/space-audit.controller';
import { SpaceAuditService } from '#/modules/spaces/routes/audit/space-audit.service';
import { MembersController } from '#/modules/spaces/routes/members/members.controller';
import { MembersService } from '#/modules/spaces/routes/members/members.service';
import { SpaceInviteEmailService } from '#/modules/spaces/routes/members/space-invite-email.service';
import { MemberSpaceIdPipe } from '#/modules/spaces/routes/pipes/member-space-id.pipe';
import { SpaceSafesController } from '#/modules/spaces/routes/safes/space-safes.controller';
import { SpaceSafesService } from '#/modules/spaces/routes/safes/space-safes.service';
import { SpaceSettingsController } from '#/modules/spaces/routes/settings/space-settings.controller';
import { SpaceSettingsService } from '#/modules/spaces/routes/settings/space-settings.service';
import { SpaceSetupService } from '#/modules/spaces/routes/setup/space-setup.service';
import { SpaceSetupApplyService } from '#/modules/spaces/routes/setup/space-setup-apply.service';
import { SpacesController } from '#/modules/spaces/routes/spaces.controller';
import { SpacesService } from '#/modules/spaces/routes/spaces.service';
import { SurveysRepositoryModule } from '#/modules/surveys/domain/surveys-repository.module';
import { Member } from '#/modules/users/datasources/entities/member.entity.db';
import { MemberEncryptionModule } from '#/modules/users/domain/members/member-encryption.module';
import { UserIdentityResolverModule } from '#/modules/users/domain/user-identity-resolver/user-identity-resolver.module';
import { UsersModule } from '#/modules/users/users.module';
import { WalletsModule } from '#/modules/wallets/wallets.module';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';

@Module({
  imports: [
    PostgresDatabaseModuleV2,
    TypeOrmModule.forFeature([
      Space,
      SpaceSafe,
      Member,
      AddressBookItem,
      AddressBookRequest,
      AddressBookTag,
      AddressBookItemTag,
      SpaceSetup,
    ]),
    forwardRef(() => AuthModule),
    forwardRef(() => UsersModule),
    // Plan limits, through `IEntitlementEnforcement`.
    forwardRef(() => EntitlementsModule),
    SpaceAuditModule,
    SpaceSafesRepositoryModule,
    KmsEncryptionModule,
    MemberEncryptionModule,
    UserIdentityResolverModule,
    WalletsModule,
    SurveysRepositoryModule,
  ],
  controllers: [
    AddressBooksController,
    AddressBookRequestsController,
    SpacesController,
    SpaceAuditController,
    SpaceSafesController,
    SpaceSettingsController,
    MembersController,
  ],
  providers: [
    AddressBooksService,
    AddressBookRequestsService,
    SpacesService,
    SpaceAuditService,
    SpaceSafesService,
    SpaceSettingsService,
    MembersService,
    SpaceInviteEmailService,
    SpaceEncryptionService,
    SpaceSetupService,
    SpaceSetupApplyService,
    { provide: ISpaceSetupApplier, useExisting: SpaceSetupApplyService },
    { provide: ISpaceSetupsRepository, useClass: SpaceSetupsRepository },
    {
      provide: ISpacesRepository,
      useClass: SpacesRepository,
    },
    {
      provide: IAddressBookItemsRepository,
      useClass: AddressBookItemsRepository,
    },
    {
      provide: IAddressBookRequestsRepository,
      useClass: AddressBookRequestsRepository,
    },
    {
      provide: IAddressBookTagsRepository,
      useClass: AddressBookTagsRepository,
    },
    SpaceIdPipe,
    MemberSpaceIdPipe,
  ],
  exports: [
    ISpacesRepository,
    SpaceSafesRepositoryModule,
    IAddressBookItemsRepository,
    IAddressBookRequestsRepository,
    ISpaceSetupsRepository,
    ISpaceSetupApplier,
    SpaceIdPipe,
  ],
})
export class SpacesModule {}
