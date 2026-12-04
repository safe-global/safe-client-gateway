// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { Job, Queue } from 'bullmq';
import type { MockedObject } from 'vitest';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import { MonthEndCaptureConsumer } from '#/modules/month-end-balances/consumers/month-end-capture.consumer';
import type { MonthEndCaptureService } from '#/modules/month-end-balances/domain/capture/month-end-capture.service';

const captureService = {
  run: vi.fn(),
} as MockedObject<MonthEndCaptureService>;
const queue = { upsertJobScheduler: vi.fn() } as MockedObject<Queue>;
const loggingService = {
  error: vi.fn(),
  warn: vi.fn(),
} as MockedObject<ILoggingService>;

function jobAt(args: { attemptsMade: number; attempts: number }): Job<unknown> {
  return {
    id: faker.string.numeric(),
    attemptsMade: args.attemptsMade,
    opts: { attempts: args.attempts },
    data: { periodEnd: '2020-01-31' },
  } as Job<unknown>;
}

describe('MonthEndCaptureConsumer', () => {
  const consumer = new MonthEndCaptureConsumer(
    captureService,
    queue,
    loggingService,
  );
  const attempts = faker.number.int({ min: 3, max: 5 });

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ now: new Date('2026-12-01T02:10:00.000Z') });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('schedules a job at 00:00 UTC on the 1st of each month', async () => {
    await consumer.onModuleInit();

    expect(queue.upsertJobScheduler).toHaveBeenCalledExactlyOnceWith(
      'month-end-capture',
      { pattern: '0 0 1 * *', tz: 'UTC' },
      { name: 'capture' },
    );
  });

  it('logs a scheduler that cannot be saved, without failing the start', async () => {
    queue.upsertJobScheduler.mockRejectedValue(new TypeError('No Redis'));

    await expect(consumer.onModuleInit()).resolves.toBeUndefined();

    expect(loggingService.error).toHaveBeenCalledExactlyOnceWith({
      type: LogType.MonthEndCaptureError,
      event: 'Month end capture scheduler not saved',
      errorName: 'TypeError',
    });
  });

  it.each([
    ['2026-12-01T00:00:02.000Z', '2026-11-30'],
    ['2027-01-01T06:10:00.000Z', '2026-12-31'],
    ['2028-03-01T02:48:00.000Z', '2028-02-29'],
  ])(
    'captures the month before an attempt at %s, not one in the job data',
    async (now, periodEnd) => {
      vi.setSystemTime(new Date(now));

      await consumer.process(jobAt({ attemptsMade: 0, attempts }));

      expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
        periodEnd,
        isFinalAttempt: false,
      });
      expect(loggingService.warn).not.toHaveBeenCalled();
    },
  );

  it('tells the capture the final attempt of the job', async () => {
    await consumer.process(jobAt({ attemptsMade: attempts - 1, attempts }));

    expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
      periodEnd: '2026-11-30',
      isFinalAttempt: true,
    });
  });

  it('logs an attempt after the 1st and still captures the month before', async () => {
    vi.setSystemTime(new Date('2026-12-02T03:00:00.000Z'));
    const job = jobAt({ attemptsMade: 1, attempts });

    await consumer.process(job);

    expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.MonthEndCaptureError,
      event: 'Month end capture attempt after the 1st',
      jobId: job.id,
    });
    expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
      periodEnd: '2026-11-30',
      isFinalAttempt: false,
    });
  });
});
