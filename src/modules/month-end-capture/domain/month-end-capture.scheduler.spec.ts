// SPDX-License-Identifier: FSL-1.1-MIT
import type { Queue } from 'bullmq';
import type { MockedObject } from 'vitest';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import type { MonthEndCaptureRun } from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';
import { MonthEndCaptureScheduler } from '#/modules/month-end-capture/domain/month-end-capture.scheduler';

const queue = {
  add: vi.fn(),
  setGlobalConcurrency: vi.fn(),
} as MockedObject<Queue<MonthEndCaptureRun>>;

const loggingService = {
  error: vi.fn(),
} as MockedObject<ILoggingService>;

describe('MonthEndCaptureScheduler', () => {
  const scheduler = new MonthEndCaptureScheduler(queue, loggingService);

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ now: new Date('2026-12-01T04:00:01.000Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('adds the job of the current hour under its fixed job ID', async () => {
    await scheduler.enqueue();

    expect(queue.add).toHaveBeenCalledExactlyOnceWith(
      'advance',
      { periodEnd: '2026-11-30', readsSafes: true, closesRows: false },
      { jobId: 'month-end-capture-2026-12-01T04' },
    );
  });

  it('adds nothing outside the capture window', async () => {
    vi.setSystemTime(new Date('2026-12-02T04:00:01.000Z'));

    await scheduler.enqueue();

    expect(queue.add).not.toHaveBeenCalled();
  });

  it('logs a job that cannot be added as an error, without its message', async () => {
    queue.add.mockRejectedValue(new TypeError('Redis at 10.0.0.1 is down'));

    await scheduler.enqueue();

    expect(loggingService.error).toHaveBeenCalledExactlyOnceWith({
      type: LogType.MonthEndCaptureError,
      event: 'Month end capture job not added',
      jobId: 'month-end-capture-2026-12-01T04',
      errorName: 'TypeError',
    });
  });

  it('runs one job at a time on all pods', async () => {
    await scheduler.onModuleInit();

    expect(queue.setGlobalConcurrency).toHaveBeenCalledExactlyOnceWith(1);
  });
});
