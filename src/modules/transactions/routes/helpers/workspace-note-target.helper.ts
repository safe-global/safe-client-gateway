// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import type { SpaceTransactionNoteTarget } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import type { ProposeTransactionDto } from '#/modules/transactions/routes/entities/propose-transaction.dto.entity';

/**
 * The transaction a Workspace note written with this proposal goes on.
 *
 * A plain proposal: the route Safe's transaction. A nested proposal: the route
 * Safe (the parent) proposes an `approveHash` call on the child Safe, its
 * `to`, so the note goes on the child transaction, the hash the call
 * approves. The parent's `approveHash` transaction gets no note.
 */
export function getWorkspaceNoteTarget(args: {
  chainId: string;
  safeAddress: Address;
  proposal: ProposeTransactionDto;
  safeDecoder: SafeDecoder;
}): SpaceTransactionNoteTarget {
  if (!args.proposal.nestedTransaction) {
    return {
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      safeTxHash: args.proposal.safeTxHash,
    };
  }

  const childHash = args.proposal.data
    ? decodeApprovedHash(args.safeDecoder, args.proposal.data)
    : null;
  if (!childHash) {
    throw new HttpExceptionNoLog(
      'Nested transaction must be approved with approveHash',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }
  return {
    chainId: args.chainId,
    safeAddress: args.proposal.to,
    safeTxHash: childHash,
  };
}

/**
 * The hash an `approveHash` call approves, or null for any other data. The
 * selector check alone is not enough: calldata sharing it but failing to
 * decode is not an `approveHash` call.
 */
function decodeApprovedHash(safeDecoder: SafeDecoder, data: Hex): Hex | null {
  if (!safeDecoder.helpers.isApproveHash(data)) {
    return null;
  }
  try {
    const decoded = safeDecoder.decodeFunctionData({ data });
    return decoded.functionName === 'approveHash' ? decoded.args[0] : null;
  } catch {
    return null;
  }
}
