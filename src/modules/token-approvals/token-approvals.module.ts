// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { SafeRepositoryModule } from '#/modules/safe/domain/safe.repository.interface';
import { TokenApprovalsRepositoryModule } from '#/modules/token-approvals/domain/token-approvals-repository.module';
import { TokenApprovalsController } from '#/modules/token-approvals/routes/token-approvals.controller';
import { TokenApprovalsService } from '#/modules/token-approvals/routes/token-approvals.service';
import { TokensModule } from '#/modules/tokens/tokens.module';
import { CaptchaModule } from '#/routes/captcha/captcha.module';

@Module({
  imports: [
    SafeRepositoryModule,
    TokenApprovalsRepositoryModule,
    TokensModule,
    CaptchaModule,
  ],
  controllers: [TokenApprovalsController],
  providers: [TokenApprovalsService],
})
export class TokenApprovalsModule {}
