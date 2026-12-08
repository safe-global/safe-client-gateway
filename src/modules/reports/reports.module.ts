// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { AuthModule } from '#/modules/auth/auth.module';
import { EntitlementsRepositoryModule } from '#/modules/entitlements/domain/entitlements-repository.module';
import { MonthEndBalancesModule } from '#/modules/month-end-balances/month-end-balances.module';
import { LiveReportFetcher } from '#/modules/reports/domain/live-report.fetcher';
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
    MonthEndBalancesModule,
    SpacesModule,
    UsersModule,
  ],
  controllers: [ReportsController],
  providers: [LiveReportFetcher, ReportsService],
})
export class ReportsModule {}
