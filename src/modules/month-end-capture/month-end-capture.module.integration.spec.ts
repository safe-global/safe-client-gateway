// SPDX-License-Identifier: FSL-1.1-MIT

import { UnknownElementException } from '@nestjs/core/errors/exceptions/unknown-element.exception';
import type { TestingModule } from '@nestjs/testing';
import { createTestModule } from '#/__tests__/testing-module';
import configuration from '#/config/entities/__tests__/configuration';
import { MonthEndCaptureScheduler } from '#/modules/month-end-capture/domain/month-end-capture.scheduler';

describe('MonthEndCaptureModule wiring', () => {
  async function compile(monthEndCapture: boolean): Promise<TestingModule> {
    const defaultConfiguration = configuration();
    return await createTestModule({
      config: () => ({
        ...defaultConfiguration,
        features: {
          ...defaultConfiguration.features,
          users: true,
          monthEndCapture,
        },
      }),
    });
  }

  it('resolves the capture when FF_MONTH_END_CAPTURE is on', async () => {
    const moduleFixture = await compile(true);

    expect(
      moduleFixture.get(MonthEndCaptureScheduler, { strict: false }),
    ).toBeInstanceOf(MonthEndCaptureScheduler);
    await moduleFixture.close();
  });

  it('leaves the capture out when FF_MONTH_END_CAPTURE is off', async () => {
    const moduleFixture = await compile(false);

    expect(() =>
      moduleFixture.get(MonthEndCaptureScheduler, { strict: false }),
    ).toThrow(UnknownElementException);
    await moduleFixture.close();
  });
});
