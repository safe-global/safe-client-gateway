// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { promiseWithTimeout } from '#/domain/common/utils/promise';

describe('promiseWithTimeout', () => {
  const timeoutMs = faker.number.int({ min: 1, max: 10_000 });

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the result and clears the timer', async () => {
    const value = faker.string.uuid();

    await expect(
      promiseWithTimeout(Promise.resolve(value), timeoutMs),
    ).resolves.toBe(value);

    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects with the error of the promise', async () => {
    const error = new Error(faker.lorem.sentence());

    await expect(
      promiseWithTimeout(Promise.reject(error), timeoutMs),
    ).rejects.toBe(error);
  });

  it('rejects if the promise does not settle in time', async () => {
    const result = promiseWithTimeout(new Promise(() => {}), timeoutMs);
    const expectation = expect(result).rejects.toThrow(
      `Timed out after ${timeoutMs} ms`,
    );

    await vi.advanceTimersByTimeAsync(timeoutMs);

    await expectation;
  });
});
