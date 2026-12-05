// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import type { MockedObject } from 'vitest';
import {
  createTestApplication,
  initTestApplication,
} from '#/__tests__/test-app.provider';
import { LogType } from '#/domain/common/entities/log-type.entity';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { MonthEndCaptureConsumer } from '#/modules/month-end-capture/consumers/month-end-capture.consumer';
import {
  MONTH_END_CAPTURE_JOB_NAME,
  MONTH_END_CAPTURE_QUEUE,
  type MonthEndCaptureRun,
} from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';
import { MonthEndCaptureScheduler } from '#/modules/month-end-capture/domain/month-end-capture.scheduler';
import { MonthEndCaptureService } from '#/modules/month-end-capture/domain/month-end-capture.service';

const captureService = {
  run: vi.fn(),
} as MockedObject<MonthEndCaptureService>;
const loggingService = {
  error: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

/** The scheduler and the consumer on a real BullMQ queue in Redis. */
describe('Month end capture queue', () => {
  let app: INestApplication;
  let queue: Queue<MonthEndCaptureRun>;
  let scheduler: MonthEndCaptureScheduler;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [
        BullModule.forRoot({
          prefix: `test-${randomUUID()}`,
          connection: {
            host: process.env.REDIS_HOST || 'localhost',
            port: Number(process.env.REDIS_PORT) || 6379,
            username: process.env.REDIS_USER,
            password: process.env.REDIS_PASS,
          },
        }),
        BullModule.registerQueue({
          name: MONTH_END_CAPTURE_QUEUE,
          defaultJobOptions: { attempts: 2 },
        }),
      ],
      providers: [
        MonthEndCaptureScheduler,
        MonthEndCaptureConsumer,
        { provide: MonthEndCaptureService, useValue: captureService },
        { provide: LoggingService, useValue: loggingService },
      ],
    }).compile();
    queue = moduleFixture.get(getQueueToken(MONTH_END_CAPTURE_QUEUE));
    scheduler = moduleFixture.get(MonthEndCaptureScheduler);
    app = createTestApplication(moduleFixture);
    await initTestApplication(app);
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.close();
    await app?.close();
  });

  function setClock(now: string): void {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) });
  }

  it('adds the job of the hour and runs the capture of that hour', async () => {
    setClock('2026-12-01T04:00:01.000Z');

    await scheduler.enqueue();

    expect(loggingService.error).not.toHaveBeenCalled();
    await expect(
      queue.getJob('month-end-capture-2026-12-01T04'),
    ).resolves.toBeDefined();
    await vi.waitFor(() =>
      expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
        run: { periodEnd: '2026-11-30', readsSafes: true, closesRows: false },
        isFinalAttempt: false,
      }),
    );
  });

  it('runs the capture of the clock for a job with forged data', async () => {
    setClock('2026-12-01T02:30:00.000Z');

    await queue.add(MONTH_END_CAPTURE_JOB_NAME, {
      periodEnd: '2020-01-31',
      readsSafes: false,
      closesRows: true,
    });

    await vi.waitFor(() =>
      expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
        run: { periodEnd: '2026-11-30', readsSafes: true, closesRows: false },
        isFinalAttempt: false,
      }),
    );
  });

  it('retries a failed capture, telling the capture its final attempt', async () => {
    setClock('2026-12-01T06:10:00.000Z');
    captureService.run.mockRejectedValueOnce(new Error('No session'));
    const run = { periodEnd: '2026-11-30', readsSafes: true, closesRows: true };

    await scheduler.enqueue();

    await vi.waitFor(() => expect(captureService.run).toHaveBeenCalledTimes(2));
    expect(captureService.run).toHaveBeenNthCalledWith(1, {
      run,
      isFinalAttempt: false,
    });
    expect(captureService.run).toHaveBeenNthCalledWith(2, {
      run,
      isFinalAttempt: true,
    });
  });

  it('fails a job outside the capture window without running the capture', async () => {
    setClock('2026-12-02T02:30:00.000Z');

    const job = await queue.add(MONTH_END_CAPTURE_JOB_NAME, {
      periodEnd: '2026-11-30',
      readsSafes: true,
      closesRows: true,
    });

    await vi.waitFor(() =>
      expect(loggingService.error).toHaveBeenCalledExactlyOnceWith({
        type: LogType.MonthEndCaptureError,
        event: 'Month end capture job failed',
        jobId: job.id,
        errorName: 'UnrecoverableError',
      }),
    );
    expect(captureService.run).not.toHaveBeenCalled();
  });
});
