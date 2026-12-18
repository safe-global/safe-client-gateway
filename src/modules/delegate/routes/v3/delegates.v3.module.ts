// SPDX-License-Identifier: FSL-1.1-MIT
import { Module } from '@nestjs/common';
import { DelegatesV3RepositoryModule } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import { DelegatorVerifierHelper } from '#/modules/delegate/routes/helpers/delegator-verifier.helper';
import { DelegatesV3Controller } from '#/modules/delegate/routes/v3/delegates.v3.controller';
import { DelegatesV3Service } from '#/modules/delegate/routes/v3/delegates.v3.service';
import { SafeRepositoryModule } from '#/modules/safe/domain/safe.repository.interface';

@Module({
  imports: [DelegatesV3RepositoryModule, SafeRepositoryModule],
  controllers: [DelegatesV3Controller],
  providers: [DelegatesV3Service, DelegatorVerifierHelper],
})
export class DelegatesV3Module {}
