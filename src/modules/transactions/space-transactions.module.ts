// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { AuthModule } from '#/modules/auth/auth.module';
import { ChainsModule } from '#/modules/chains/chains.module';
import { FeatureFlagsModule } from '#/modules/chains/feature-flags/feature-flags.module';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import { EntitlementsModule } from '#/modules/entitlements/entitlements.module';
import { SafeRepositoryModule } from '#/modules/safe/domain/safe.repository.interface';
import { SpaceTransactionNotesModule } from '#/modules/space-transaction-notes/space-transaction-notes.module';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { SpaceTransactionNotesService } from '#/modules/transactions/routes/space-transaction-notes.service';
import { SpaceTransactionsController } from '#/modules/transactions/routes/space-transactions.controller';
import { SpaceTransactionsService } from '#/modules/transactions/routes/space-transactions.service';
import { TransactionsModule } from '#/modules/transactions/transactions.module';
import { MemberEncryptionModule } from '#/modules/users/domain/members/member-encryption.module';
import { UsersModule } from '#/modules/users/users.module';
import { WalletsModule } from '#/modules/wallets/wallets.module';

/**
 * The transaction queue of a Space, kept apart from `TransactionsModule`
 * because that module is unconditional and `SpacesModule` is not: importing
 * `SpacesModule` from there would serve its controllers even with
 * `features.users` off. `AppModule` registers this one alongside
 * `SpacesModule`.
 *
 * `AuthGuard` resolves `IAuthRepository` here, `SpaceIdPipe`
 * `ISpacesRepository`, `assertMember` `IMembersRepository`, and the "sign"
 * count the caller's wallets from `IWalletsRepository`. The search reads names
 * from `IAddressBookItemsRepository` and `IChainsRepository`.
 *
 * Workspace notes live here too, next to the queue that carries them: their
 * storage comes from `SpaceTransactionNotesModule`, the plan check from
 * `EntitlementsModule`, the chain's `WORKSPACE_NOTES` flag from
 * `FeatureFlagsModule`, the author names from `MemberEncryptionModule` and
 * the child Safe of a nested proposal from `SafeRepositoryModule`.
 */
@Module({
  imports: [
    TransactionsModule,
    AuthModule,
    ChainsModule,
    EntitlementsModule,
    FeatureFlagsModule,
    MemberEncryptionModule,
    SafeRepositoryModule,
    SpaceTransactionNotesModule,
    SpacesModule,
    UsersModule,
    WalletsModule,
  ],
  controllers: [SpaceTransactionsController],
  providers: [
    SafeDecoder,
    SpaceTransactionNotesService,
    SpaceTransactionsService,
  ],
})
export class SpaceTransactionsModule {}
