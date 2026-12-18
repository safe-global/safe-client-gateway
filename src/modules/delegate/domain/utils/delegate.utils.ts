// SPDX-License-Identifier: FSL-1.1-MIT
import { type Address, isAddressEqual } from 'viem';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';

/**
 * Whether a delegate registration was granted by a current owner of the Safe.
 *
 * The delegates API also serves registrations whose delegator never was, or no
 * longer is, an owner. Those grant nothing, so a registration must pass this
 * check before its delegate is treated as a proposer of the Safe.
 */
export function isDelegatedByOwner(
  delegate: Pick<Delegate, 'delegator'>,
  owners: ReadonlyArray<Address>,
): boolean {
  return owners.some((owner) => isAddressEqual(owner, delegate.delegator));
}
