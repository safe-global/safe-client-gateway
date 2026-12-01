// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { AuthModule } from '#/modules/auth/auth.module';
import { BalancesModule } from '#/modules/balances/balances.module';
import { ChainsModule } from '#/modules/chains/chains.module';
import { PortfolioModule } from '#/modules/portfolio/portfolio.module';
import { SpacesModule } from '#/modules/spaces/spaces.module';
import { UsersModule } from '#/modules/users/users.module';
import { WorkspaceReportMapper } from '#/modules/workspace-reports/routes/workspace-report.mapper';
import { SpacesReportsController } from '#/modules/workspace-reports/routes/workspace-reports.controller';
import { WorkspaceReportsService } from '#/modules/workspace-reports/routes/workspace-reports.service';
import { ZerionModule } from '#/modules/zerion/zerion.module';

/**
 * Registered by `AppModule` alongside `SpacesModule`, under the same
 * `features.users` flag, so the route only exists where Workspaces do.
 *
 * `AuthGuard` resolves `IAuthRepository` here, `SpaceIdPipe`
 * `ISpacesRepository`, and `assertMember` `IMembersRepository`.
 */
@Module({
  imports: [
    AuthModule,
    UsersModule,
    SpacesModule,
    PortfolioModule,
    BalancesModule,
    ChainsModule,
    ZerionModule,
  ],
  controllers: [SpacesReportsController],
  providers: [WorkspaceReportsService, WorkspaceReportMapper],
})
export class WorkspaceReportsModule {}
