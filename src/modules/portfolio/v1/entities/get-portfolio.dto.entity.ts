// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { z } from 'zod';
import { MAX_PORTFOLIO_CHAIN_IDS } from '#/modules/portfolio/schemas/chain-ids.schema';
import type { GetPortfolioDtoSchema } from '#/modules/portfolio/v1/entities/schemas/get-portfolio.dto.schema';

export class GetPortfolioDto implements z.infer<typeof GetPortfolioDtoSchema> {
  @ApiPropertyOptional({
    description: 'Fiat currency code for balance conversion (e.g., USD, EUR)',
    example: 'USD',
    default: 'USD',
  })
  public readonly fiatCode!: string;

  @ApiProperty({
    description: `Comma-separated list of chain IDs, at most ${MAX_PORTFOLIO_CHAIN_IDS}. The address must be a Safe on at least one of them.`,
    example: '1,137,42161',
  })
  public readonly chainIds!: Array<string>;

  @ApiPropertyOptional({
    description: 'If true, only returns trusted tokens',
    example: true,
    default: true,
  })
  public readonly trusted!: boolean;

  @ApiPropertyOptional({
    description: 'If true, filters out dust positions (balance < $0.001 USD)',
    example: true,
    default: true,
  })
  public readonly excludeDust!: boolean;

  @ApiPropertyOptional({
    description:
      'If true, waits for position data to be aggregated before responding (up to 30s)',
    example: false,
    default: false,
  })
  public readonly sync!: boolean;
}
