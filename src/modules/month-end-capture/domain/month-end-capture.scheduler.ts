// SPDX-License-Identifier: FSL-1.1-MIT
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { Queue } from 'bullmq';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import {
  getMonthEndCaptureRun,
  MONTH_END_CAPTURE_JOB_NAME,
  MONTH_END_CAPTURE_QUEUE,
  type MonthEndCaptureRun,
} from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';

/**
 * Adds the job of each hourly run on the 1st, UTC: the reads until 06:00,
 * then the closes of what is still open. Every pod adds it under the same
 * job ID, and the queue keeps one, so one worker does each run. The schedule
 * is in code, so losing Redis costs one run.
 */
@Injectable()
export class MonthEndCaptureScheduler implements OnModuleInit {
  constructor(
    @InjectQueue(MONTH_END_CAPTURE_QUEUE)
    private readonly queue: Queue<MonthEndCaptureRun>,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {}

  /** One run at a time on all pods, so the configured Zerion rate is the total. */
  public async onModuleInit(): Promise<void> {
    await this.queue.setGlobalConcurrency(1);
  }

  @Cron('0 * 1 * *', {
    timeZone: 'UTC',
    disabled: process.env.NODE_ENV === 'test',
  })
  public async enqueue(): Promise<void> {
    const current = getMonthEndCaptureRun(new Date());
    if (!current) {
      return;
    }
    try {
      // The consumer ignores the data; it is there to read the queue.
      await this.queue.add(MONTH_END_CAPTURE_JOB_NAME, current.run, {
        jobId: current.jobId,
      });
    } catch (error) {
      this.loggingService.error({
        type: LogType.MonthEndCaptureError,
        event: 'Month end capture job not added',
        jobId: current.jobId,
        errorName: asError(error).name,
      });
    }
  }
}
