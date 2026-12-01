// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Address } from 'viem';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';

export const SpaceReportAssetKinds = ['token', 'position'] as const;

export type SpaceReportAssetKind = (typeof SpaceReportAssetKinds)[number];

export const SpaceReportSafeStatuses = ['ok', 'unavailable'] as const;

export type SpaceReportSafeStatus = (typeof SpaceReportSafeStatuses)[number];

export class SpaceReportAsset {
  @ApiProperty({
    enum: SpaceReportAssetKinds,
    description:
      'token: held in the Safe. position: a DeFi position (Zerion chains only).',
  })
  readonly kind: SpaceReportAssetKind;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The protocol of a position; null for a token.',
  })
  readonly protocol: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Zerion position type of a position (deposit, loan, staked, locked, reward, ...); null for a token.',
  })
  readonly positionType: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Token contract address; null for the native token.',
  })
  readonly tokenAddress: Address | null;
  @ApiProperty()
  readonly symbol: string;
  @ApiProperty()
  readonly name: string;
  @ApiProperty()
  readonly decimals: number;
  @ApiProperty({ type: String, nullable: true })
  readonly logoUri: string | null;
  @ApiProperty({ description: 'Raw balance, in base units.' })
  readonly balance: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Price of one token. Decimal string; null when unpriced, and for positions.',
  })
  readonly price: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Value of the balance. Decimal string, negative for loans; null when unpriced, in which case it counts in no total.',
  })
  readonly value: string | null;

  constructor(args: {
    kind: SpaceReportAssetKind;
    protocol: string | null;
    positionType: string | null;
    tokenAddress: Address | null;
    symbol: string;
    name: string;
    decimals: number;
    logoUri: string | null;
    balance: string;
    price: string | null;
    value: string | null;
  }) {
    this.kind = args.kind;
    this.protocol = args.protocol;
    this.positionType = args.positionType;
    this.tokenAddress = args.tokenAddress;
    this.symbol = args.symbol;
    this.name = args.name;
    this.decimals = args.decimals;
    this.logoUri = args.logoUri;
    this.balance = args.balance;
    this.price = args.price;
    this.value = args.value;
  }
}

export class SpaceReportSafe {
  @ApiProperty()
  readonly chainId: string;
  @ApiProperty({ type: String, description: 'Checksummed Safe address.' })
  readonly address: Address;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Name from the Workspace address book for this address and chain; null when there is none.',
  })
  readonly name: string | null;
  @ApiProperty({
    enum: SpaceReportSafeStatuses,
    description:
      'unavailable: the Safe could not be read; it has no assets and counts in no total.',
  })
  readonly status: SpaceReportSafeStatus;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'When the data was fetched: the Zerion snapshot time on Zerion chains, the time the Transaction Service answered elsewhere. Null when unavailable.',
  })
  readonly fetchedAt: string | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Sum of the priced assets. Decimal string; null when unavailable or when it holds assets but none is priced.',
  })
  readonly total: string | null;
  @ApiProperty({
    type: SpaceReportAsset,
    isArray: true,
    description: 'Sorted by value, highest first; unpriced assets last.',
  })
  readonly assets: Array<SpaceReportAsset>;

  constructor(args: {
    chainId: string;
    address: Address;
    name: string | null;
    status: SpaceReportSafeStatus;
    fetchedAt: string | null;
    total: string | null;
    assets: Array<SpaceReportAsset>;
  }) {
    this.chainId = args.chainId;
    this.address = args.address;
    this.name = args.name;
    this.status = args.status;
    this.fetchedAt = args.fetchedAt;
    this.total = args.total;
    this.assets = args.assets;
  }
}

/** One Workspace Safe on one chain, named from the Workspace address book. */
export type SpaceReportSafeRow = Pick<
  SpaceReportSafe,
  'chainId' | 'address' | 'name'
>;

/** A {@link SpaceReportSafeRow} whose chain resolved. */
export type ChainRow = SpaceReportSafeRow & { chain: Chain };

export class SpaceReport {
  @ApiProperty({ description: 'Fiat currency of every price and value.' })
  readonly currency: string;
  @ApiProperty({ type: String, format: 'date-time' })
  readonly generatedAt: string;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Sum of the Safe totals that could be valued. Decimal string, net of loans; null when the Workspace has Safes but none could be valued.',
  })
  readonly total: string | null;
  @ApiProperty({
    type: SpaceReportSafe,
    isArray: true,
    description:
      'One entry per Safe and chain of the Workspace, testnets excluded. Sorted by total, highest first; unavailable Safes last.',
  })
  readonly safes: Array<SpaceReportSafe>;

  constructor(args: {
    currency: string;
    generatedAt: string;
    total: string | null;
    safes: Array<SpaceReportSafe>;
  }) {
    this.currency = args.currency;
    this.generatedAt = args.generatedAt;
    this.total = args.total;
    this.safes = args.safes;
  }
}
