// SPDX-License-Identifier: FSL-1.1-MIT
import { randomUUID } from 'node:crypto';
import { BullModule, getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Job, Queue } from 'bullmq';
import type { MockedObject } from 'vitest';
import {
  createTestApplication,
  initTestApplication,
} from '#/__tests__/test-app.provider';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { MonthEndCaptureConsumer } from '#/modules/month-end-balances/consumers/month-end-capture.consumer';
import { MonthEndCaptureService } from '#/modules/month-end-balances/domain/capture/month-end-capture.service';
import {
  MONTH_END_CAPTURE_JOB_NAME,
  MONTH_END_CAPTURE_QUEUE,
} from '#/modules/month-end-balances/domain/capture/month-end-capture-job.entity';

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
  let queue: Queue;
  let consumer: MonthEndCaptureConsumer;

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
          defaultJobOptions: {
            attempts: 2,
            backoff: { type: 'fixed', delay: 0 },
          },
        }),
      ],
      providers: [
        MonthEndCaptureConsumer,
        { provide: MonthEndCaptureService, useValue: captureService },
        { provide: LoggingService, useValue: loggingService },
      ],
    }).compile();
    queue = moduleFixture.get(getQueueToken(MONTH_END_CAPTURE_QUEUE));
    consumer = moduleFixture.get(MonthEndCaptureConsumer);
    app = createTestApplication(moduleFixture);
    await initTestApplication(app);
  });

  beforeEach(async () => {
    vi.resetAllMocks();
    await queue.obliterate({ force: true });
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

  /** The job the scheduler added, run now as if its time had come. */
  async function runScheduledJob(): Promise<Job> {
    const [job] = await queue.getDelayed();
    setClock('2026-12-01T00:00:05.000Z');
    await job.promote();
    return job;
  }

  it('schedules one job for 00:00 UTC on the next 1st, with the queue options', async () => {
    setClock('2026-11-15T10:00:00.000Z');

    await consumer.onModuleInit();
    await consumer.onModuleInit();

    const delayed = await queue.getDelayed();
    expect(delayed.map((job) => job.id)).toEqual([
      `repeat:month-end-capture:${Date.parse('2026-12-01T00:00:00.000Z')}`,
    ]);
    expect(delayed[0]).toMatchObject({
      name: MONTH_END_CAPTURE_JOB_NAME,
      opts: expect.objectContaining({
        attempts: 2,
        backoff: { type: 'fixed', delay: 0 },
      }),
    });
    await expect(queue.getJobSchedulers()).resolves.toEqual([
      expect.objectContaining({
        key: 'month-end-capture',
        pattern: '0 0 1 * *',
        tz: 'UTC',
      }),
    ]);
  });

  it('captures the month before the scheduled job when its time comes', async () => {
    setClock('2026-11-15T10:00:00.000Z');
    await consumer.onModuleInit();

    await runScheduledJob();

    await vi.waitFor(() =>
      expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
        periodEnd: '2026-11-30',
        isFinalAttempt: false,
      }),
    );
  });

  it('retries a capture that throws, telling the capture its final attempt', async () => {
    setClock('2026-11-15T10:00:00.000Z');
    await consumer.onModuleInit();
    captureService.run.mockRejectedValueOnce(new Error('Safes left'));

    await runScheduledJob();

    await vi.waitFor(() => expect(captureService.run).toHaveBeenCalledTimes(2));
    expect(captureService.run).toHaveBeenNthCalledWith(1, {
      periodEnd: '2026-11-30',
      isFinalAttempt: false,
    });
    expect(captureService.run).toHaveBeenNthCalledWith(2, {
      periodEnd: '2026-11-30',
      isFinalAttempt: true,
    });
  });

  it('captures the month before now, whatever the job data holds', async () => {
    setClock('2027-01-01T00:30:00.000Z');

    await queue.add(MONTH_END_CAPTURE_JOB_NAME, { periodEnd: '2020-01-31' });

    await vi.waitFor(() =>
      expect(captureService.run).toHaveBeenCalledExactlyOnceWith({
        periodEnd: '2026-12-31',
        isFinalAttempt: false,
      }),
    );
  });
});
