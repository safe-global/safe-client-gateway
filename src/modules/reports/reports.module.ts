// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { AuthModule } from '#/modules/auth/auth.module';
import { EntitlementsRepositoryModule } from '#/modules/entitlements/domain/entitlements-repository.module';
import { MonthEndBalancesRepositoryModule } from '#/modules/month-end-balances/domain/month-end-balances-repository.module';
import { MonthEndReadingModule } from '#/modules/month-end-reading/month-end-reading.module';
import { AssetGroups } from '#/modules/reports/domain/asset-groups';
import { LiveReportReader } from '#/modules/reports/domain/live-report.reader';
import { ReportsController } from '#/modules/reports/routes/reports.controller';
import { ReportsService } from '#/modules/reports/routes/reports.service';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { UsersModule } from '#/modules/users/users.module';

/**
 * The Reports routes of a Workspace. `AuthGuard` resolves `IAuthRepository`
 * here, `SpaceIdPipe` `ISpacesRepository`, and `assertMember`
 * `IMembersRepository`.
 */
@Module({
  imports: [
    AuthModule,
    EntitlementsRepositoryModule,
    MonthEndBalancesRepositoryModule,
    MonthEndReadingModule,
    SpacesModule,
    UsersModule,
  ],
  controllers: [ReportsController],
  providers: [AssetGroups, LiveReportReader, ReportsService],
})
export class ReportsModule {}
