// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { walletApprovalBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import type { WalletApprovals } from '#/modules/token-approvals/domain/entities/wallet-approvals.entity';

export function walletApprovalsBuilder(): IBuilder<WalletApprovals> {
  return new Builder<WalletApprovals>()
    .with(
      'approvals',
      faker.helpers.multiple(() => walletApprovalBuilder().build(), {
        count: { min: 1, max: 5 },
      }),
    )
    .with('isComplete', faker.datatype.boolean());
}
