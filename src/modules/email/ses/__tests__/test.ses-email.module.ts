// SPDX-License-Identifier: FSL-1.1-MIT

import { Global, Module } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { SesEmailQueueService } from '#/modules/email/ses/ses-email-queue.service';

@Global()
@Module({
  providers: [
    {
      provide: SesEmailQueueService,
      useFactory: (): MockedObject<SesEmailQueueService> =>
        ({
          enqueue: vi.fn().mockResolvedValue(undefined),
        }) as unknown as MockedObject<SesEmailQueueService>,
    },
  ],
  exports: [SesEmailQueueService],
})
export class TestSesEmailModule {}
