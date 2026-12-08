// SPDX-License-Identifier: FSL-1.1-MIT
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';
import type { MonthEndHolding } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';

/**
 * The asset of a holding in the by-asset view: Zerion's ID, the same on every
 * network, else the token on its own network.
 */
export function getAssetId(
  holding: Pick<MonthEndHolding, 'chainId' | 'tokenAddress' | 'fungibleId'>,
): string {
  if (holding.fungibleId !== null) {
    return holding.fungibleId;
  }
  if (holding.tokenAddress === null) {
    return `${holding.chainId}:native`;
  }
  return getChainAddressKey({
    chainId: holding.chainId,
    address: holding.tokenAddress,
  });
}
