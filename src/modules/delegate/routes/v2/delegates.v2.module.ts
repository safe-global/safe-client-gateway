// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { DelegatesV2RepositoryModule } from '#/modules/delegate/domain/v2/delegates.v2.repository.interface';
import { DelegatorVerifierHelper } from '#/modules/delegate/routes/helpers/delegator-verifier.helper';
import { DelegatesV2Controller } from '#/modules/delegate/routes/v2/delegates.v2.controller';
import { DelegatesV2Service } from '#/modules/delegate/routes/v2/delegates.v2.service';
import { SafeRepositoryModule } from '#/modules/safe/domain/safe.repository.interface';

@Module({
  imports: [DelegatesV2RepositoryModule, SafeRepositoryModule],
  controllers: [DelegatesV2Controller],
  providers: [DelegatesV2Service, DelegatorVerifierHelper],
})
export class DelegatesV2Module {}
