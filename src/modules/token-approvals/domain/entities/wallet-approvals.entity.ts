// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { WalletApprovalSchema } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';

export type WalletApprovals = z.infer<typeof WalletApprovalsSchema>;

export const WalletApprovalsSchema = z.object({
  approvals: z.array(WalletApprovalSchema),
  isComplete: z.boolean(),
});
