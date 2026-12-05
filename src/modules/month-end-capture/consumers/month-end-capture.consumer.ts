// SPDX-License-Identifier: FSL-1.1-MIT
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import {
  getMonthEndCaptureRun,
  MONTH_END_CAPTURE_QUEUE,
} from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';
import {
  type MonthEndCaptureReport,
  MonthEndCaptureService,
} from '#/modules/month-end-capture/domain/month-end-capture.service';

@Processor(MONTH_END_CAPTURE_QUEUE)
export class MonthEndCaptureConsumer extends WorkerHost {
  constructor(
    private readonly captureService: MonthEndCaptureService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    super();
  }

  /**
   * Runs the capture for the current time, whatever the job holds, so a job
   * written to the queue by anyone else cannot pick a period or close rows.
   *
   * @param job - Only its attempts are read
   * @throws {UnrecoverableError} outside the capture window, without retries
   */
  public async process(job: Job<unknown>): Promise<MonthEndCaptureReport> {
    const current = getMonthEndCaptureRun(new Date());
    if (!current) {
      throw new UnrecoverableError('Outside the month end capture window');
    }
    return await this.captureService.run({
      run: current.run,
      isFinalAttempt: job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    });
  }

  /** The next hourly run does what this one left open. */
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
