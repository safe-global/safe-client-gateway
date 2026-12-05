// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Job, UnrecoverableError } from 'bullmq';
import type { MockedObject } from 'vitest';
import type { ILoggingService } from '#/logging/logging.interface';
import { MonthEndCaptureConsumer } from '#/modules/month-end-capture/consumers/month-end-capture.consumer';
import type { MonthEndCaptureService } from '#/modules/month-end-capture/domain/month-end-capture.service';

const captureService = {
  run: vi.fn(),
} as MockedObject<MonthEndCaptureService>;
const loggingService = { error: vi.fn() } as MockedObject<ILoggingService>;

function jobAt(args: { attemptsMade: number; attempts: number }): Job<unknown> {
  return {
    attemptsMade: args.attemptsMade,
    opts: { attempts: args.attempts },
    data: { periodEnd: '2020-01-31', readsSafes: false, closesRows: true },
  } as Job<unknown>;
}

describe('MonthEndCaptureConsumer', () => {
  const consumer = new MonthEndCaptureConsumer(captureService, loggingService);
  const attempts = faker.number.int({ min: 3, max: 5 });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the capture that the clock gives, not the one the job holds', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T02:10:00.000Z') });

    await consumer.process(jobAt({ attemptsMade: 0, attempts }));

    expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
      run: { periodEnd: '2026-11-30', readsSafes: true, closesRows: false },
      isFinalAttempt: false,
    });
  });

  it('reads and closes when the clock reaches the last read', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T06:20:00.000Z') });

    await consumer.process(jobAt({ attemptsMade: 0, attempts }));

    expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
      run: { periodEnd: '2026-11-30', readsSafes: true, closesRows: true },
      isFinalAttempt: false,
    });
  });

  it('only closes for a late job or retry later on the 1st', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T09:05:00.000Z') });

    await consumer.process(jobAt({ attemptsMade: 1, attempts }));

    expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
      run: { periodEnd: '2026-11-30', readsSafes: false, closesRows: true },
      isFinalAttempt: false,
    });
  });

  it('tells the capture the final attempt of the job', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T06:40:00.000Z') });

    await consumer.process(jobAt({ attemptsMade: attempts - 1, attempts }));

    expect(captureService.run).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ isFinalAttempt: true }),
    );
  });

  it.each(['2026-12-02T00:00:00.000Z', '2026-12-02T00:10:00.000Z'])(
    'rejects a job at %s, after the 1st, without retries',
    async (now) => {
      vi.useFakeTimers({ now: new Date(now) });

      await expect(
        consumer.process(jobAt({ attemptsMade: 0, attempts })),
      ).rejects.toThrow(
        new UnrecoverableError('Outside the month end capture window'),
      );
      expect(captureService.run).not.toHaveBeenCalled();
    },
  );
});
