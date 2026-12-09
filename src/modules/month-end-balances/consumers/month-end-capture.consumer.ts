// SPDX-License-Identifier: FSL-1.1-MIT
import {
  InjectQueue,
  OnWorkerEvent,
  Processor,
  WorkerHost,
} from '@nestjs/bullmq';
import { Inject, type OnModuleInit } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { MonthEndCaptureReport } from '#/modules/month-end-balances/domain/capture/entities/month-end-capture-run.entity';
import { MonthEndCaptureService } from '#/modules/month-end-balances/domain/capture/month-end-capture.service';
import {
  MONTH_END_CAPTURE_JOB_NAME,
  MONTH_END_CAPTURE_QUEUE,
  MONTH_END_CAPTURE_SCHEDULE,
  MONTH_END_CAPTURE_SCHEDULER_ID,
} from '#/modules/month-end-balances/domain/capture/month-end-capture-job.entity';
import { getPeriodEndBefore } from '#/modules/month-end-balances/domain/helpers/period-end.helpers';

@Processor(MONTH_END_CAPTURE_QUEUE)
export class MonthEndCaptureConsumer
  extends WorkerHost
  implements OnModuleInit
{
  constructor(
    private readonly captureService: MonthEndCaptureService,
    @InjectQueue(MONTH_END_CAPTURE_QUEUE)
    private readonly queue: Queue,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    super();
  }

  /**
   * Every pod upserts the same scheduler, so the queue keeps one job a month
   * with the queue's default job options. A failure is logged, not thrown:
   * the next start upserts it again.
   */
  public async onModuleInit(): Promise<void> {
    try {
      await this.queue.upsertJobScheduler(
        MONTH_END_CAPTURE_SCHEDULER_ID,
        MONTH_END_CAPTURE_SCHEDULE,
        { name: MONTH_END_CAPTURE_JOB_NAME },
      );
    } catch (error) {
      this.loggingService.error({
        type: LogType.MonthEndCaptureError,
        event: 'Month end capture scheduler not saved',
        errorName: asError(error).name,
      });
    }
  }

  /**
   * Captures the period that ended before now. Every attempt runs on the 1st,
   * UTC; one on a later day, after an outage, is logged and still captures
   * the period before now.
   *
   * @param job - Only its ID and attempts are read
   */
  public async process(job: Job<unknown>): Promise<MonthEndCaptureReport> {
    const now = new Date();
    if (now.getUTCDate() !== 1) {
      this.loggingService.warn({
        type: LogType.MonthEndCaptureError,
        event: 'Month end capture attempt after the 1st',
        jobId: job.id,
      });
    }
    return await this.captureService.run({
      periodEnd: getPeriodEndBefore(now),
      isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    });
  }

  @OnWorkerEvent('failed')
  public onFailed(job: Job<unknown> | undefined, error: Error): void {
    this.loggingService.error({
      type: LogType.MonthEndCaptureError,
      event: 'Month end capture job failed',
      jobId: job?.id,
      errorName: error.name,
    });
  }

  @OnWorkerEvent('error')
  public onWorkerError(error: Error): void {
    this.loggingService.error({
      type: LogType.JobError,
      source: MonthEndCaptureConsumer.name,
      event: 'Worker encountered an error',
      errorName: error.name,
    });
  }
}
