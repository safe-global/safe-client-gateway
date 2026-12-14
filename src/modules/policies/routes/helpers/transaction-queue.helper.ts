// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';
import { SAFE_QUEUE_SERVICE_MAX_LIMIT } from '#/domain/common/constants';
import type { ILoggingService } from '#/logging/logging.interface';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/** A safety valve against a runaway queue. */
export const MAX_TRANSACTION_QUEUE_PAGES_TO_SCAN = 10;

/**
 * The whole queue of a Safe, read page by page up to
 * {@link MAX_TRANSACTION_QUEUE_PAGES_TO_SCAN} pages.
 */
export async function readTransactionQueue(args: {
  safeRepository: ISafeRepository;
  loggingService: ILoggingService;
  chainId: string;
  safeAddress: Address;
  safe: Safe;
}): Promise<Array<MultisigTransaction>> {
  const transactions: Array<MultisigTransaction> = [];
  let next: string | null = null;

  for (let page = 0; page < MAX_TRANSACTION_QUEUE_PAGES_TO_SCAN; page++) {
    const queue = await args.safeRepository.getTransactionQueue({
      chainId: args.chainId,
      safe: args.safe,
      limit: SAFE_QUEUE_SERVICE_MAX_LIMIT,
      offset: page * SAFE_QUEUE_SERVICE_MAX_LIMIT,
    });
    transactions.push(...queue.results);
    next = queue.next;

    if (!next) {
      break;
    }
  }

  if (next) {
    args.loggingService.debug({
      message: 'Truncated a Safe transaction queue at the page cap',
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      pages: MAX_TRANSACTION_QUEUE_PAGES_TO_SCAN,
    });
  }

  return transactions;
}
