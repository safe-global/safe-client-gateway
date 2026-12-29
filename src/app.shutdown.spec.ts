// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { configureShutdownHooks } from '#/app.provider';
import { limitShutdownTime } from '#/app.shutdown';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';

describe('limitShutdownTime', () => {
  const timeout = faker.number.int({ min: 1_000, max: 30_000 });
  const loggingService = {
    error: vi.fn(),
  } as MockedObject<ILoggingService>;
  const listeners = new Map<string | symbol, () => void>();

  beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers();
    listeners.clear();
    vi.spyOn(process, 'once').mockImplementation((signal, listener) => {
      listeners.set(signal, listener);
      return process;
    });
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(['SIGTERM', 'SIGINT'])(
    'ends the process when it has not stopped in time after %s',
    (signal) => {
      limitShutdownTime(loggingService, timeout);

      listeners.get(signal)?.();
      vi.advanceTimersByTime(timeout - 1);
      expect(process.exit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(process.exit).toHaveBeenCalledExactlyOnceWith(1);
      expect(loggingService.error).toHaveBeenCalledExactlyOnceWith(
        `Not stopped after ${timeout} ms, ending the process`,
      );
    },
  );

  it('does nothing while the process is not asked to stop', () => {
    limitShutdownTime(loggingService, timeout);

    vi.advanceTimersByTime(timeout * 2);

    expect(process.exit).not.toHaveBeenCalled();
  });

  it.each([
    [true, 0],
    [false, 1],
  ])(
    'is set up with the shutdown hooks (development: %s)',
    (isDevelopment, count) => {
      const settings: Record<string, unknown> = {
        'application.isDevelopment': isDevelopment,
        'application.shutdownTimeoutMilliseconds': timeout,
      };
      const enableShutdownHooks = vi.fn();
      const app = {
        enableShutdownHooks,
        get: (token: unknown) =>
          token === LoggingService
            ? loggingService
            : { getOrThrow: (key: string) => settings[key] },
      } as unknown as INestApplication;

      configureShutdownHooks(app);

      expect(enableShutdownHooks).toHaveBeenCalledTimes(count);
      // Without a listener, development instances stop at once
      expect(listeners.has('SIGTERM')).toBe(!isDevelopment);
      listeners.get('SIGTERM')?.();
      vi.advanceTimersByTime(timeout - 1);
      expect(process.exit).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(process.exit).toHaveBeenCalledTimes(count);
    },
  );
});
