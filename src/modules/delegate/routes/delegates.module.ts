// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { DelegateRepositoryModule } from '#/modules/delegate/domain/delegate.repository.interface';
import { DelegatesController } from '#/modules/delegate/routes/delegates.controller';
import { DelegatesService } from '#/modules/delegate/routes/delegates.service';
import { DelegatorVerifierHelper } from '#/modules/delegate/routes/helpers/delegator-verifier.helper';
import { SafeRepositoryModule } from '#/modules/safe/domain/safe.repository.interface';

@Module({
  imports: [DelegateRepositoryModule, SafeRepositoryModule],
  controllers: [DelegatesController],
  providers: [DelegatesService, DelegatorVerifierHelper],
})
export class DelegatesModule {}
