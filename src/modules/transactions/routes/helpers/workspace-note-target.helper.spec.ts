// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { encodeFunctionData, getAddress, parseAbi } from 'viem';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import { safeTxHashBuilder } from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import {
  nestedTransactionDtoBuilder,
  proposeTransactionDtoBuilder,
} from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { getWorkspaceNoteTarget } from '#/modules/transactions/routes/helpers/workspace-note-target.helper';

const APPROVE_HASH_ABI = parseAbi([
  'function approveHash(bytes32 hashToApprove)',
]);
const TRANSFER_ABI = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
]);

describe('getWorkspaceNoteTarget', () => {
  const safeDecoder = new SafeDecoder();

  it('returns the route Safe transaction for a plain proposal', () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const proposal = proposeTransactionDtoBuilder().build();

    expect(
      getWorkspaceNoteTarget({ chainId, safeAddress, proposal, safeDecoder }),
    ).toStrictEqual({ chainId, safeAddress, safeTxHash: proposal.safeTxHash });
  });

  it('returns only the child transaction for a nested proposal', () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());
    const childHash = safeTxHashBuilder();
    const proposal = proposeTransactionDtoBuilder()
      .with(
        'data',
        encodeFunctionData({
          abi: APPROVE_HASH_ABI,
          functionName: 'approveHash',
          args: [childHash],
        }),
      )
      .with('nestedTransaction', nestedTransactionDtoBuilder().build())
      .build();

    expect(
      getWorkspaceNoteTarget({ chainId, safeAddress, proposal, safeDecoder }),
    ).toStrictEqual({
      chainId,
      safeAddress: proposal.to,
      safeTxHash: childHash,
    });
  });

  it('throws 422 for a nested proposal whose data is not approveHash', () => {
    const proposal = proposeTransactionDtoBuilder()
      .with(
        'data',
        encodeFunctionData({
          abi: TRANSFER_ABI,
          functionName: 'transfer',
          args: [getAddress(faker.finance.ethereumAddress()), 1n],
        }),
      )
      .with('nestedTransaction', nestedTransactionDtoBuilder().build())
      .build();

    expect(() =>
      getWorkspaceNoteTarget({
        chainId: faker.string.numeric(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
        proposal,
        safeDecoder,
      }),
    ).toThrow(
      expect.objectContaining({
        message: 'Nested transaction must be approved with approveHash',
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      }),
    );
  });

  it('throws 422 for a nested proposal with no data', () => {
    const proposal = proposeTransactionDtoBuilder()
      .with('data', null)
      .with('nestedTransaction', nestedTransactionDtoBuilder().build())
      .build();

    expect(() =>
      getWorkspaceNoteTarget({
        chainId: faker.string.numeric(),
        safeAddress: getAddress(faker.finance.ethereumAddress()),
        proposal,
        safeDecoder,
      }),
    ).toThrow(
      expect.objectContaining({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      }),
    );
  });
});
