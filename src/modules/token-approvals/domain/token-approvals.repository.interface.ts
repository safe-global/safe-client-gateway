// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';
import type { WalletApprovals } from '#/modules/token-approvals/domain/entities/wallet-approvals.entity';

export const ITokenApprovalsRepository = Symbol('ITokenApprovalsRepository');

export interface ITokenApprovalsRepository {
  isSupportedChain(chainId: string): boolean;

  getApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<WalletApprovals>;

  getAllowances(args: {
    chainId: string;
    owner: Address;
    pairs: Array<{ token: Address; spender: Address }>;
  }): Promise<Array<TokenAllowance>>;

  clearApprovals(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<void>;
}
