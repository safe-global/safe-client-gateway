// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import {
  type ConfigurationRequest,
  ConfigurationRequestKind,
  ConfigurationRequestStatus,
  type LinkedTransaction,
} from '#/modules/policies/domain/entities/configuration-request.entity';
import type { PolicyConfiguration } from '#/modules/policies/domain/entities/policy-configuration.entity';
import { PolicyConfigurationDto } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import {
  SafeRefDto,
  type SafeRefResponse,
} from '#/modules/policies/routes/entities/policy.dto.entity';

export class LinkedTransactionDto implements LinkedTransaction {
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Null for an apply or cancel known only from its event',
  })
  public readonly safeTxHash!: Hex | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The Ethereum transaction; null until executed',
  })
  public readonly transactionHash!: Hex | null;
  @ApiProperty({ type: Number, nullable: true })
  public readonly nonce!: number | null;
  @ApiProperty({ type: Number, nullable: true })
  public readonly confirmations!: number | null;
  @ApiProperty({ type: Number, nullable: true })
  public readonly confirmationsRequired!: number | null;
  @ApiProperty()
  public readonly isExecuted!: boolean;
  @ApiProperty({
    description: "Not executed, and its nonce is the Safe's next one",
  })
  public readonly canRunNow!: boolean;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Unix seconds; null until executed',
  })
  public readonly executedAt!: number | null;
}

export class ConfigurationRequestTransactionsDto {
  @ApiProperty({
    type: LinkedTransactionDto,
    description: 'The Safe transaction the request was stored for',
  })
  public readonly request!: LinkedTransaction;
  @ApiProperty({
    type: LinkedTransactionDto,
    isArray: true,
    description:
      '`applyConfiguration` calls of the root: queued ones while the request is active, then the executed one that closed it',
  })
  public readonly apply!: Array<LinkedTransaction>;
  @ApiProperty({
    type: LinkedTransactionDto,
    isArray: true,
    description:
      "`invalidateRoot` calls of the root: queued ones while the request is active, then the executed ones in the request's window",
  })
  public readonly cancel!: Array<LinkedTransaction>;
  @ApiProperty({
    type: LinkedTransactionDto,
    isArray: true,
    description:
      '`setGuard(0)` calls on the Safe after its latest removal applied, queued or executed; empty on any other request',
  })
  public readonly guardRemoval!: Array<LinkedTransaction>;
}

export class ConfigurationRequestDto implements ConfigurationRequest {
  @ApiProperty({ type: SafeRefDto })
  public readonly safe!: SafeRefResponse;
  @ApiProperty({
    type: String,
    description: 'The Safe transaction the request was stored for: its id',
  })
  public readonly safeTxHash!: Hex;
  @ApiProperty({
    enum: Object.values(ConfigurationRequestKind),
    description:
      "`request`: `requestConfiguration`, then `applyConfiguration` after the delay. `setup`: `configureImmediately`, applied as it executes. `removal`: a request allowing the Safe's `setGuard` and `setModuleGuard`, to take the guard off.",
  })
  public readonly kind!: ConfigurationRequestKind;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The guard the root was requested on; null until then',
  })
  public readonly guard!: Address | null;
  @ApiProperty({ type: String })
  public readonly root!: Hex;
  @ApiProperty({ type: PolicyConfigurationDto, isArray: true })
  public readonly configurations!: Array<PolicyConfiguration>;
  @ApiProperty({
    enum: Object.values(ConfigurationRequestStatus),
    description: [
      '`queued`: not executed, its nonce not used yet.',
      '`processing`: executed, its event or an apply or cancel of its root not indexed yet.',
      '`delay`: requested on-chain, before `readyAt`.',
      '`ready`: from `readyAt` until `expiresAt`.',
      '`applied`: the root was applied in this request’s window.',
      '`cancelled`: the root was invalidated, or requested again, before it expired.',
      '`expired`: `expiresAt` passed first.',
      '`failed`: a setup executed without success.',
      "`guard-removal`: the Safe's latest removal applied, and the guard still on the Safe.",
      '`guard-removal-pending`: as `guard-removal`, with a `setGuard(0)` transaction queued.',
      '`removed`: the guard came off the Safe after this removal applied.',
      '`replaced`: another transaction executed at its nonce.',
      '`rejected`: a rejection executed at its nonce.',
    ].join(' '),
  })
  public readonly status!: ConfigurationRequestStatus;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Unix seconds of the block the root was requested in',
  })
  public readonly requestedAt!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Unix seconds `applyConfiguration` is valid from',
  })
  public readonly readyAt!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Unix seconds `applyConfiguration` is valid until',
  })
  public readonly expiresAt!: number | null;
  @ApiProperty({ description: 'Unix seconds the request was stored' })
  public readonly createdAt!: number;
  @ApiProperty({ type: ConfigurationRequestTransactionsDto })
  public readonly transactions!: ConfigurationRequestTransactionsDto;
}
