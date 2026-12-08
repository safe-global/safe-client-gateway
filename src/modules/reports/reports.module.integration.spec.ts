// SPDX-License-Identifier: FSL-1.1-MIT

import type { TestingModule } from '@nestjs/testing';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { ReportsController } from '#/modules/reports/routes/reports.controller';

describe('ReportsModule wiring', () => {
  async function compile(workspaceReports: boolean): Promise<TestingModule> {
    const defaultConfiguration = configuration();
    return await createTestModule({
      config: () => ({
        ...defaultConfiguration,
        features: {
          ...defaultConfiguration.features,
          users: true,
          workspaceReports,
        },
      }),
    });
  }

  it('serves the reports when FF_WORKSPACE_REPORTS is on', async () => {
    const moduleFixture = await compile(true);

    expect(
      moduleFixture.get(ReportsController, { strict: false }),
    ).toBeInstanceOf(ReportsController);
    await moduleFixture.close();
  });

  it('loads the reports even when FF_WORKSPACE_REPORTS is off', async () => {
    const moduleFixture = await compile(false);

    expect(
      moduleFixture.get(ReportsController, { strict: false }),
    ).toBeInstanceOf(ReportsController);
    await moduleFixture.close();
  });
});
