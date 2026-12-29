// SPDX-License-Identifier: FSL-1.1-MIT
import { setTimeout } from 'node:timers/promises';
import { faker } from '@faker-js/faker';
import { RepeatedClears } from '#/modules/notifications/domain/v2/helpers/repeated-clears.helper';

describe('RepeatedClears', () => {
  const giveUpAfterMilliseconds = faker.number.int({
    min: 60_000,
    max: 600_000,
  });
  const clear = vi.fn<(key: string) => Promise<unknown>>();
  const onGiveUp = vi.fn();
  const onError = vi.fn();
  let failing: Set<string>;
  let target: RepeatedClears;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    failing = new Set();
    clear.mockImplementation((key) =>
      failing.has(key)
        ? Promise.reject(new Error(faker.lorem.sentence()))
        : Promise.resolve(1),
    );
    target = new RepeatedClears(clear, {
      retryDelayMilliseconds: 1,
      giveUpAfterMilliseconds,
      onGiveUp,
      onError,
    });
  });

  afterEach(async () => {
    failing.clear();
    await target.finish();
    vi.useRealTimers();
  });

  function getKeys(count: number): Array<string> {
    return faker.helpers.uniqueArray(faker.string.uuid, count);
  }

  function countTries(key: string): number {
    return clear.mock.calls.filter(([cleared]) => cleared === key).length;
  }

  it('should clear each key once', async () => {
    const keys = getKeys(3);

    await target.run([...keys, ...keys]);

    expect(clear.mock.calls).toEqual(keys.map((key) => [key]));
  });

  it('should not wait for the repeats', async () => {
    const [key] = getKeys(1);
    failing.add(key);

    await expect(target.run([key])).resolves.toBeUndefined();
  });

  it('should repeat only what failed, until it succeeds', async () => {
    const [failed, cleared] = getKeys(2);
    failing.add(failed);
    await target.run([failed, cleared]);
    await vi.waitFor(() => expect(countTries(failed)).toBeGreaterThan(3));

    failing.clear();
    await target.finish();
    clear.mockClear();
    await target.run([cleared]);

    expect(clear.mock.calls).toEqual([[cleared]]);
  });

  it('should try one key at a time while all fail', async () => {
    const keys = getKeys(5);
    failing = new Set(keys);
    let running = 0;
    let mostAtOnce = 0;
    await target.run(keys);
    await target.run(keys);
    clear.mockClear();
    clear.mockImplementation(async () => {
      mostAtOnce = Math.max(mostAtOnce, ++running);
      await setTimeout(3);
      running--;
      throw new Error(faker.lorem.sentence());
    });

    await vi.waitFor(() =>
      expect(clear.mock.calls.length).toBeGreaterThan(keys.length),
    );

    expect(mostAtOnce).toBe(1);
    clear.mockResolvedValue(1);
  });

  it('should clear the others if one keeps failing', async () => {
    const [stuck, other] = getKeys(2);
    failing.add(stuck).add(other);
    await target.run([stuck, other]);
    const triesBefore = countTries(other);

    failing.delete(other);

    await vi.waitFor(() =>
      expect(countTries(other)).toBeGreaterThan(triesBefore),
    );
  });

  it('should repeat a newer clear that failed after an older one succeeded', async () => {
    const [key] = getKeys(1);
    const older = Promise.withResolvers<number>();
    clear
      .mockReturnValueOnce(older.promise)
      .mockRejectedValueOnce(new Error(faker.lorem.sentence()));
    const olderRun = target.run([key]);
    const newerRun = target.run([key]);

    older.resolve(1);
    await Promise.all([olderRun, newerRun]);

    await vi.waitFor(() => expect(countTries(key)).toBe(3));
  });

  it('should report an error of the loop and repeat again after it', async () => {
    const [expired, next] = getKeys(2);
    const error = new Error(faker.lorem.sentence());
    failing.add(expired).add(next);
    onGiveUp.mockImplementationOnce(() => {
      throw error;
    });
    await target.run([expired]);
    vi.setSystemTime(Date.now() + giveUpAfterMilliseconds);
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledExactlyOnceWith(error),
    );

    await target.run([next]);

    await vi.waitFor(() => expect(countTries(next)).toBeGreaterThan(1));
  });

  it('should give up once the entry has expired', async () => {
    const [key] = getKeys(1);
    failing.add(key);
    await target.run([key]);

    vi.setSystemTime(Date.now() + giveUpAfterMilliseconds);

    await vi.waitFor(() =>
      expect(onGiveUp).toHaveBeenCalledExactlyOnceWith(key),
    );
    clear.mockClear();
    await target.finish();
    expect(clear).not.toHaveBeenCalled();
  });

  it('should try the open keys a last time', async () => {
    const [key] = getKeys(1);
    target = new RepeatedClears(clear, {
      retryDelayMilliseconds: 60_000,
      giveUpAfterMilliseconds,
      onGiveUp,
      onError,
    });
    failing.add(key);
    await target.run([key]);
    failing.clear();

    await target.finish();

    expect(countTries(key)).toBe(2);
  });
});
