// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Address } from 'viem';

export class TokenApprovalToken {
  @ApiProperty({ type: String })
  readonly address!: Address;

  @ApiProperty({ type: String, nullable: true })
  readonly name!: string | null;

  @ApiProperty({ type: String, nullable: true })
  readonly symbol!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  readonly decimals!: number | null;

  @ApiProperty({ type: String, nullable: true })
  readonly logoUri!: string | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description: 'Provider spam heuristic; null when unknown',
  })
  readonly possibleSpam!: boolean | null;
}

export class TokenApprovalSpender {
  @ApiProperty({ type: String })
  readonly address!: Address;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Organisation behind the spender, e.g. Uniswap',
  })
  readonly entity!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Label of the spender contract, e.g. Uniswap: Router v2',
  })
  readonly addressLabel!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'HTTPS logo of the entity; null when absent or invalid',
  })
  readonly entityLogoUri!: string | null;
}

export class TokenApproval {
  @ApiProperty({ type: TokenApprovalToken })
  readonly token!: TokenApprovalToken;

  @ApiProperty({ type: TokenApprovalSpender })
  readonly spender!: TokenApprovalSpender;

  @ApiProperty({
    description:
      'Current on-chain allowance in base units, as a decimal string',
  })
  readonly allowance!: string;
}

export class TokenApprovals {
  @ApiProperty({ type: TokenApproval, isArray: true })
  readonly results!: Array<TokenApproval>;

  @ApiProperty({
    description:
      'False when the list may be missing approvals: the provider page cap was hit, a later page failed, or the allowance read did not reach the chain. A token whose own allowance call reverts is left out without setting this to false.',
  })
  readonly isComplete!: boolean;
}
