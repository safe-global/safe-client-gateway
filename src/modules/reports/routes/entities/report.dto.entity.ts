// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Address } from 'viem';
import {
  MonthEndBalanceState,
  type MonthEndHolding,
  MonthEndSafeSource,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import {
  type AssetBreakdown,
  type NetworkBreakdown,
  type Report,
  ReportSafeStatus,
  type ReportStatement,
  type ReportSummary,
  type ReportTotals,
  type SafeBreakdown,
  type StatementSafe,
} from '#/modules/reports/domain/entities/report.entity';

const DECIMAL = {
  type: String,
  description: 'A decimal string',
  example: '1234.56',
} as const;

const NULLABLE_DECIMAL = { ...DECIMAL, nullable: true } as const;

const CHANGE = {
  ...NULLABLE_DECIMAL,
  description:
    'Change against the period before. Null unless both periods are ' +
    'complete and in the same currency',
} as const;

class ReportTotalsDto implements ReportTotals {
  @ApiProperty({ description: 'YYYY-MM, or `now`', example: '2026-11' })
  public readonly period!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Last day of the month; null for `now`',
    example: '2026-11-30',
  })
  public readonly periodEnd!: string | null;

  @ApiProperty({ enum: Object.values(MonthEndBalanceState) })
  public readonly state!: MonthEndBalanceState;

  @ApiProperty({
    description: 'Currency of every value of the period',
    example: 'EUR',
  })
  public readonly fiatCode!: string;

  @ApiProperty({
    ...NULLABLE_DECIMAL,
    description: 'Sum of the fetched Safes; null while in progress',
  })
  public readonly total!: string | null;

  @ApiProperty({ description: 'Number of Safes in the period' })
  public readonly safeCount!: number;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Start of the capture, or the time of the live fetch',
  })
  public readonly capturedAt!: Date;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  public readonly closedAt!: Date | null;
}

export class ReportSummaryDto extends ReportTotalsDto implements ReportSummary {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The period the change is against',
    example: '2026-10',
  })
  public readonly previousPeriod!: string | null;

  @ApiProperty(CHANGE)
  public readonly change!: string | null;
}

export class ReportsDto {
  @ApiProperty({ type: ReportSummaryDto, description: 'The live balances' })
  public readonly now!: ReportSummaryDto;

  @ApiProperty({
    type: ReportSummaryDto,
    isArray: true,
    description: 'The newest month ends, newest first',
  })
  public readonly periods!: Array<ReportSummaryDto>;
}

class SafeIdentityDto {
  @ApiProperty({ example: '1' })
  public readonly chainId!: string;

  @ApiProperty({ type: String })
  public readonly address!: Address;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Name in the Workspace address book',
  })
  public readonly name!: string | null;

  @ApiProperty({
    enum: Object.values(ReportSafeStatus),
    description:
      '`removed` for a Safe of the period before that is not in this one',
  })
  public readonly status!: ReportSafeStatus;

  @ApiProperty({
    enum: Object.values(MonthEndSafeSource),
    nullable: true,
    description: '`tx_service` values tokens only, without positions',
  })
  public readonly source!: MonthEndSafeSource | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  public readonly fetchedAt!: string | null;

  @ApiProperty(NULLABLE_DECIMAL)
  public readonly total!: string | null;
}

export class SafeBreakdownDto extends SafeIdentityDto implements SafeBreakdown {
  @ApiProperty(CHANGE)
  public readonly change!: string | null;
}

export class NetworkBreakdownDto implements NetworkBreakdown {
  @ApiProperty({ example: '1' })
  public readonly chainId!: string;

  @ApiProperty(DECIMAL)
  public readonly total!: string;

  @ApiProperty(CHANGE)
  public readonly change!: string | null;
}

export class AssetBreakdownDto implements AssetBreakdown {
  @ApiProperty({
    description:
      'The ID of the asset on every network, such as `eth` for ether, ' +
      'else `{chainId}:{tokenAddress}` or `{chainId}:native`',
    example: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  })
  public readonly assetId!: string;

  @ApiProperty({ example: 'USDC' })
  public readonly symbol!: string;

  @ApiProperty({ example: 'USD Coin' })
  public readonly name!: string;

  @ApiProperty({
    description: '`wallet` for a token, else the position type',
    example: 'wallet',
  })
  public readonly type!: string;

  @ApiProperty({ type: String, nullable: true, example: null })
  public readonly protocol!: string | null;

  @ApiProperty({ type: String, isArray: true, example: ['1', '8453'] })
  public readonly chainIds!: Array<string>;

  @ApiProperty({ ...DECIMAL, description: 'Negative for debt' })
  public readonly quantity!: string;

  @ApiProperty({
    ...NULLABLE_DECIMAL,
    description: 'Negative for debt; null when no holding has a price',
  })
  public readonly value!: string | null;

  @ApiProperty(CHANGE)
  public readonly quantityChange!: string | null;

  @ApiProperty(CHANGE)
  public readonly valueChange!: string | null;
}

export class ReportDto extends ReportSummaryDto implements Report {
  @ApiProperty({
    description:
      'Whether both periods are complete and in the same currency; the ' +
      'changes are null otherwise',
  })
  public readonly comparable!: boolean;

  @ApiProperty({ type: SafeBreakdownDto, isArray: true })
  public readonly bySafe!: Array<SafeBreakdownDto>;

  @ApiProperty({ type: NetworkBreakdownDto, isArray: true })
  public readonly byNetwork!: Array<NetworkBreakdownDto>;

  @ApiProperty({ type: AssetBreakdownDto, isArray: true })
  public readonly byAsset!: Array<AssetBreakdownDto>;
}

export class HoldingDto implements MonthEndHolding {
  @ApiProperty({ example: '1' })
  public readonly chainId!: string;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for the native token',
  })
  public readonly tokenAddress!: Address | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'The ID of the asset on every network; null when the Transaction ' +
      'Service valued the Safe',
    example: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  })
  public readonly fungibleId!: string | null;

  @ApiProperty({ example: 'wallet' })
  public readonly type!: string;

  @ApiProperty({ type: String, nullable: true })
  public readonly protocol!: string | null;

  @ApiProperty({ example: 'USDC' })
  public readonly symbol!: string;

  @ApiProperty({ example: 'USD Coin' })
  public readonly name!: string;

  @ApiProperty({ ...DECIMAL, description: 'Negative for debt' })
  public readonly quantity!: string;

  @ApiProperty({
    ...NULLABLE_DECIMAL,
    description:
      'Unit price; null when the source gives none, as for every DeFi ' +
      'position, whose value is still set',
  })
  public readonly price!: string | null;

  @ApiProperty({ ...NULLABLE_DECIMAL, description: 'Negative for debt' })
  public readonly value!: string | null;
}

export class StatementSafeDto extends SafeIdentityDto implements StatementSafe {
  @ApiProperty({
    type: HoldingDto,
    isArray: true,
    description: 'Empty when the Safe was not fetched',
  })
  public readonly holdings!: Array<HoldingDto>;
}

export class ReportStatementDto
  extends ReportTotalsDto
  implements ReportStatement
{
  @ApiProperty({ type: StatementSafeDto, isArray: true })
  public readonly safes!: Array<StatementSafeDto>;
}
