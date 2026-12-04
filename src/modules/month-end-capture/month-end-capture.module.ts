// SPDX-License-Identifier: FSL-1.1-MIT
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { JobQueueShutdownHook } from '#/datasources/job-queue/job-queue.shutdown.hook';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { EntitlementsRepositoryModule } from '#/modules/entitlements/domain/entitlements-repository.module';
import { MonthEndBalancesRepositoryModule } from '#/modules/month-end-balances/domain/month-end-balances-repository.module';
import { MonthEndCaptureConsumer } from '#/modules/month-end-capture/consumers/month-end-capture.consumer';
import { MONTH_END_CAPTURE_QUEUE } from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';
import { MonthEndCaptureScheduler } from '#/modules/month-end-capture/domain/month-end-capture.scheduler';
import { MonthEndCaptureService } from '#/modules/month-end-capture/domain/month-end-capture.service';
import { MonthEndReadingModule } from '#/modules/month-end-reading/month-end-reading.module';

// Hourly capture on the 1st; loaded under FF_MONTH_END_CAPTURE and FF_USERS.
@Module({
  imports: [
    BullModule.registerQueueAsync({
      name: MONTH_END_CAPTURE_QUEUE,
      useFactory: (configurationService: IConfigurationService) => ({
        defaultJobOptions: {
          removeOnComplete: configurationService.getOrThrow(
            'monthEndCapture.queue.removeOnComplete',
          ),
          removeOnFail: configurationService.getOrThrow(
            'monthEndCapture.queue.removeOnFail',
          ),
          attempts: configurationService.getOrThrow<number>(
            'monthEndCapture.queue.attempts',
          ),
          backoff: configurationService.getOrThrow(
            'monthEndCapture.queue.backoff',
          ),
        },
      }),
      inject: [IConfigurationService],
    }),
    EntitlementsRepositoryModule,
    MonthEndBalancesRepositoryModule,
    MonthEndReadingModule,
  ],
  providers: [
    {
      provide: JobQueueShutdownHook,
      useFactory: (
        queue: Queue,
        logging: ILoggingService,
      ): JobQueueShutdownHook => new JobQueueShutdownHook(queue, logging),
      inject: [getQueueToken(MONTH_END_CAPTURE_QUEUE), LoggingService],
    },
    MonthEndCaptureConsumer,
    MonthEndCaptureScheduler,
    MonthEndCaptureService,
  ],
})
export class MonthEndCaptureModule {}
