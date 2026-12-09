// SPDX-License-Identifier: FSL-1.1-MIT
import type { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';

/**
 * Whether a space has a trialing or active subscription: the statuses that
 * hold the active plan.
 */
export async function hasLiveSubscription(
  subscriptionsRepository: Pick<
    ISubscriptionsRepository,
    'getSubscriptionSummary'
  >,
  spaceId: Space['id'],
): Promise<boolean> {
  const { activePlanId } =
    await subscriptionsRepository.getSubscriptionSummary(spaceId);
  return activePlanId !== null;
}
