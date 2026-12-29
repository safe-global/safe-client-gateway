// SPDX-License-Identifier: FSL-1.1-MIT

import type { DataSource } from 'typeorm';
import type { MockedObject } from 'vitest';

export const mockPostgresDataSource = {
  getRepository: vi.fn(),
  query: vi.fn(),
  runMigrations: vi.fn(),
  showMigrations: vi.fn(),
  initialize: vi.fn(),
} as unknown as MockedObject<DataSource>;
