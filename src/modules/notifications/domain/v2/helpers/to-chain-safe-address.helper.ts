// SPDX-License-Identifier: FSL-1.1-MIT
import type { NotificationSubscription } from '#/modules/notifications/datasources/entities/notification-subscription.entity.db';
import type { ChainSafeAddress } from '#/modules/safe/domain/entities/chain-safe-address.entity';

export function toChainSafeAddress(
  subscription: Pick<NotificationSubscription, 'chain_id' | 'safe_address'>,
): ChainSafeAddress {
  return {
    chainId: subscription.chain_id,
    safeAddress: subscription.safe_address,
  };
}
