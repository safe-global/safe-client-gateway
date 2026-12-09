// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { CacheFirstDataSourceModule } from '#/datasources/cache/cache.first.data.source.module';
import { BlockchainModule } from '#/modules/blockchain/blockchain.module';
import { MoralisApi } from '#/modules/token-approvals/datasources/moralis-api.service';
import { TokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository';
import { ITokenApprovalsRepository } from '#/modules/token-approvals/domain/token-approvals.repository.interface';

// Standalone so EventCacheHelperModule can clear the cache while the
// endpoint itself stays behind FF_TOKEN_APPROVALS.
@Module({
  imports: [BlockchainModule, CacheFirstDataSourceModule],
  providers: [
    MoralisApi,
    { provide: ITokenApprovalsRepository, useClass: TokenApprovalsRepository },
  ],
  exports: [ITokenApprovalsRepository],
})
export class TokenApprovalsRepositoryModule {}
