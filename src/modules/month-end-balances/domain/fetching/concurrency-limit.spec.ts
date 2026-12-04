// SPDX-License-Identifier: FSL-1.1-MIT
import { ConcurrencyLimit } from '#/modules/month-end-balances/domain/fetching/concurrency-limit';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('ConcurrencyLimit', () => {
  it('runs no more than the limit at once and starts the rest in order', async () => {
    const limit = new ConcurrencyLimit(2);
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const started: Array<number> = [];
    let running = 0;
    let mostRunning = 0;

    const runs = gates.map((gate, index) =>
      limit.run(async () => {
        started.push(index);
        running++;
        mostRunning = Math.max(mostRunning, running);
        await gate.promise;
        running--;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    gates[1].resolve();
    await vi.waitFor(() => expect(started).toEqual([0, 1, 2]));
    gates[0].resolve();
    gates[2].resolve();
    gates[3].resolve();
    await Promise.all(runs);

    expect(started).toEqual([0, 1, 2, 3]);
    expect(mostRunning).toBe(2);
  });

  it('frees the slot of a request that fails', async () => {
    const limit = new ConcurrencyLimit(1);
    const error = new Error('Upstream failed');

    await expect(limit.run(() => Promise.reject(error))).rejects.toThrow(error);

    await expect(limit.run(() => Promise.resolve('next'))).resolves.toBe(
      'next',
    );
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects a limit of %d', (max) => {
    expect(() => new ConcurrencyLimit(max)).toThrow(
      `Concurrent requests must be an integer of at least 1, got ${max}.`,
    );
  });
});
