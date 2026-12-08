// SPDX-License-Identifier: FSL-1.1-MIT
import { ReportPeriodSchema } from '#/modules/reports/domain/entities/report-period.entity';

describe('ReportPeriodSchema', () => {
  it.each(['now', '2026-11', '2027-01', '1999-12'])('accepts %s', (value) => {
    expect(ReportPeriodSchema.safeParse(value).success).toBe(true);
  });

  it.each(['2026-13', '2026-00', '2026-1', '2026-11-30', 'Now', ''])(
    'rejects %s',
    (value) => {
      expect(ReportPeriodSchema.safeParse(value).success).toBe(false);
    },
  );
});
