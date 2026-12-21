// SPDX-License-Identifier: FSL-1.1-MIT
import { type Address, isAddressEqual } from 'viem';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';

/**
 * Whether a delegate registration was granted by a current owner of the Safe.
 *
 * A registration grants proposer rights only while its delegator owns the Safe.
 */
export function isDelegatedByOwner(
  delegate: Pick<Delegate, 'delegator'>,
  owners: ReadonlyArray<Address>,
): boolean {
  return owners.some((owner) => isAddressEqual(owner, delegate.delegator));
}
