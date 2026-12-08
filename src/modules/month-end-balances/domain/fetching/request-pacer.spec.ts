// SPDX-License-Identifier: FSL-1.1-MIT
import { RequestPacer } from '#/modules/month-end-balances/domain/fetching/request-pacer';

describe('RequestPacer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the first request at once and spaces out the next ones', async () => {
    const pacer = new RequestPacer(2);
    const started: Array<number> = [];
    const startedAt = Date.now();

    const waits = [1, 2, 3].map(() =>
      pacer.wait().then(() => started.push(Date.now() - startedAt)),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(waits);

    expect(started).toEqual([0, 500, 1_000]);
  });

  it('does not save up unused slots while idle', async () => {
    const pacer = new RequestPacer(1);
    await pacer.wait();
    await vi.advanceTimersByTimeAsync(5_000);
    const startedAt = Date.now();
    const started: Array<number> = [];

    const waits = [1, 2].map(() =>
      pacer.wait().then(() => started.push(Date.now() - startedAt)),
    );
    await vi.advanceTimersByTimeAsync(1_000);
    await Promise.all(waits);

    expect(started).toEqual([0, 1_000]);
  });

  it.each([0, -1, Number.NaN])('rejects a rate of %d', (rate) => {
    expect(() => new RequestPacer(rate)).toThrow(
      `Requests per second must be above 0, got ${rate}.`,
    );
  });
});
