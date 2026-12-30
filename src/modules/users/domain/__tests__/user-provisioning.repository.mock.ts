// SPDX-License-Identifier: FSL-1.1-MIT
import type { MockedObject } from 'vitest';
import type { IUserProvisioningRepository } from '#/modules/users/domain/user-provisioning.repository.interface';

export function createMockUserProvisioningRepository(): MockedObject<IUserProvisioningRepository> {
  return {
    provision: vi.fn(() => Promise.resolve(null)),
  } as MockedObject<IUserProvisioningRepository>;
}
