// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getMonthEndCaptureRun } from '#/modules/month-end-capture/domain/entities/month-end-capture-job.entity';

describe('getMonthEndCaptureRun', () => {
  it('captures the month that ended at 00:00 UTC', () => {
    const current = getMonthEndCaptureRun(new Date('2026-12-01T00:00:03.000Z'));

    expect(current).toStrictEqual({
      jobId: 'month-end-capture-2026-12-01T00',
      run: {
        periodEnd: '2026-11-30',
        readsSafes: true,
        closesRows: false,
      },
    });
  });

  it('captures December in the run on 1 January', () => {
    const current = getMonthEndCaptureRun(new Date('2027-01-01T03:00:00.000Z'));

    expect(current?.run.periodEnd).toBe('2026-12-31');
  });

  it('captures the last day of February in a leap year', () => {
    const current = getMonthEndCaptureRun(new Date('2028-03-01T01:00:00.000Z'));

    expect(current?.run.periodEnd).toBe('2028-02-29');
  });

  it('gives every pod the same job ID within one hour', () => {
    const minute = faker.number.int({ min: 0, max: 59 });
    const early = getMonthEndCaptureRun(new Date('2026-12-01T02:00:00.000Z'));
    const late = getMonthEndCaptureRun(
      new Date(`2026-12-01T02:${String(minute).padStart(2, '0')}:59.999Z`),
    );

    expect(late?.jobId).toBe(early?.jobId);
  });

  it('gives a job ID without a colon', () => {
    const current = getMonthEndCaptureRun(new Date('2026-12-01T05:30:00.000Z'));

    expect(current?.jobId).not.toContain(':');
  });

  it.each([0, 1, 2, 3, 4, 5])(
    'reads and leaves the rows open at %i:00 UTC',
    (hour) => {
      const now = new Date(Date.UTC(2026, 11, 1, hour));

      expect(getMonthEndCaptureRun(now)?.run).toMatchObject({
        readsSafes: true,
        closesRows: false,
      });
    },
  );

  it('reads for the last time and closes the rows at 06:00 UTC', () => {
    const now = new Date(Date.UTC(2026, 11, 1, 6, 59));

    expect(getMonthEndCaptureRun(now)?.run).toMatchObject({
      readsSafes: true,
      closesRows: true,
    });
  });

  it.each([7, 12, 23])(
    'only closes the rows left open at %i:00 UTC',
    (hour) => {
      const now = new Date(Date.UTC(2026, 11, 1, hour));

      expect(getMonthEndCaptureRun(now)?.run).toMatchObject({
        readsSafes: false,
        closesRows: true,
      });
    },
  );

  it('still closes at 23:59 UTC on the 1st', () => {
    const now = new Date('2026-12-01T23:59:59.999Z');

    expect(getMonthEndCaptureRun(now)?.run.closesRows).toBe(true);
  });

  it.each([
    '2026-11-30T23:59:59.999Z',
    '2026-12-02T00:00:00.000Z',
    '2026-12-15T04:00:00.000Z',
  ])('has no run at %s, outside the window', (now) => {
    expect(getMonthEndCaptureRun(new Date(now))).toBeNull();
  });
});
