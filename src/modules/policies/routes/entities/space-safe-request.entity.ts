// SPDX-License-Identifier: FSL-1.1-MIT
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';

/** A request on one Safe of a Space, by an authenticated caller. */
export type SpaceSafeRequest = {
  spaceId: Space['id'];
  safe: SafeRef;
  authPayload: AuthPayload;
};
