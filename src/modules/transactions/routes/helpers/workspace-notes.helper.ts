// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address, Hex } from 'viem';
import {
  MULTISIG_TRANSACTION_PREFIX,
  TRANSACTION_ID_SEPARATOR,
} from '#/modules/transactions/routes/constants';
import type { QueuedItem } from '#/modules/transactions/routes/entities/queued-item.entity';
import { TransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/transaction-queued-item.entity';
import { WorkspaceNoteSafeTxHashSchema } from '#/modules/transactions/routes/entities/schemas/workspace-notes-query.schema';
import type { SpaceQueueItems } from '#/modules/transactions/routes/entities/space-queued-item-page.entity';

export function getSafeKey(chainId: string, address: Address): string {
  return `${chainId}:${address.toLowerCase()}`;
}

export function getTransactionKey(chainId: string, safeTxHash: Hex): string {
  return `${chainId}:${safeTxHash}`;
}

/**
 * The lowercase safeTxHash of a queued transaction, null for a label or a
 * conflict header. The queue's `Transaction` has no safeTxHash field, so it is
 * read from the id, `multisig_<safe>_<safeTxHash>`.
 */
export function getQueuedSafeTxHash(item: QueuedItem): Hex | null {
  if (!(item instanceof TransactionQueuedItem)) {
    return null;
  }
  const [prefix, , safeTxHash] = item.transaction.id.split(
    TRANSACTION_ID_SEPARATOR,
  );
  if (prefix !== MULTISIG_TRANSACTION_PREFIX) {
    return null;
  }
  const result = WorkspaceNoteSafeTxHashSchema.safeParse(safeTxHash);
  return result.success ? result.data : null;
}

/** The safeTxHashes of the queued transactions, by chain. */
export function getQueuedSafeTxHashesByChain(
  results: SpaceQueueItems,
): Map<string, Array<Hex>> {
  const queues = Object.values(results).flatMap((itemsByChain) =>
    Object.entries(itemsByChain),
  );
  const safeTxHashesByChain = new Map<string, Array<Hex>>();
  for (const [chainId, items] of queues) {
    const safeTxHashes = items
      .map(getQueuedSafeTxHash)
      .filter((safeTxHash) => safeTxHash !== null);
    if (safeTxHashes.length > 0) {
      safeTxHashesByChain.set(chainId, [
        ...(safeTxHashesByChain.get(chainId) ?? []),
        ...safeTxHashes,
      ]);
    }
  }
  return safeTxHashesByChain;
}
