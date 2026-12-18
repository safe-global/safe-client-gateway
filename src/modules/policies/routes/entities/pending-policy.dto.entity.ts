// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import {
  type PendingDelayedGuardPolicies,
  PendingDelayedGuardPoliciesStatus,
  type PendingGuardInstallation,
  type PendingGuardInstallationChange,
  PendingGuardInstallationChangeKind,
  PendingGuardInstallationStatus,
  type PendingGuardPoliciesCancellation,
  PendingGuardPoliciesCancellationStatus,
  type PendingImmediateGuardPolicies,
  PendingImmediateGuardPoliciesStatus,
  type PendingPolicyConfiguration,
  type PendingQueuedPolicy,
  type PendingSpendingLimitChange,
  PendingSpendingLimitChangeKind,
  type PendingSpendingLimitData,
} from '#/modules/policies/domain/entities/pending-policy.entity';
import type { ModuleEnforcement } from '#/modules/policies/domain/entities/policy-enforcement.entity';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import type { Token } from '#/modules/policies/domain/entities/token.entity';
import { PolicyConfigurationDto } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';
import {
  Erc20TokenMetadataDto,
  ModuleEnforcementDto,
  NativeTokenMetadataDto,
  SafeRefDto,
  SafeRefResponse,
  SpendingLimitTokenMetadataSchema,
} from '#/modules/policies/routes/entities/policy.dto.entity';

export class EnableModuleChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.EnableModule] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.EnableModule;
}

export class AddDelegateChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.AddDelegate] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.AddDelegate;
  @ApiProperty({
    type: String,
    description:
      'The address being added as a delegate in AllowanceModule contract',
  })
  public readonly delegate!: Address;
}

export class RemoveDelegateChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.RemoveDelegate] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.RemoveDelegate;
  @ApiProperty({
    type: String,
    description: 'The delegate being removed',
  })
  public readonly delegate!: Address;
  @ApiProperty({
    description: "Whether the delegate's allowances are deleted along with it",
  })
  public readonly removeAllowances!: boolean;
}

@ApiExtraModels(NativeTokenMetadataDto, Erc20TokenMetadataDto)
export class SetAllowanceChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.SetAllowance] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.SetAllowance;
  @ApiProperty({ type: String })
  public readonly delegate!: Address;
  @ApiProperty({
    type: String,
    description: 'The token the limit applies to; zero address for native',
  })
  public readonly token!: Address;
  @ApiProperty({
    ...SpendingLimitTokenMetadataSchema,
    nullable: true,
    description: 'Metadata of `token`; null when it could not be resolved',
  })
  public readonly tokenMetadata!: Token | null;
  @ApiProperty({ description: 'Per-window ceiling, in base units' })
  public readonly amount!: string;
  @ApiProperty({ description: 'Window length in minutes; 0 never resets' })
  public readonly resetPeriodMinutes!: number;
}

@ApiExtraModels(NativeTokenMetadataDto, Erc20TokenMetadataDto)
export class ResetAllowanceChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.ResetAllowance] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.ResetAllowance;
  @ApiProperty({ type: String })
  public readonly delegate!: Address;
  @ApiProperty({ type: String })
  public readonly token!: Address;
  @ApiProperty({
    ...SpendingLimitTokenMetadataSchema,
    nullable: true,
    description: 'Metadata of `token`; null when it could not be resolved',
  })
  public readonly tokenMetadata!: Token | null;
}

@ApiExtraModels(NativeTokenMetadataDto, Erc20TokenMetadataDto)
export class DeleteAllowanceChangeDto {
  @ApiProperty({ enum: [PendingSpendingLimitChangeKind.DeleteAllowance] })
  public readonly kind!: typeof PendingSpendingLimitChangeKind.DeleteAllowance;
  @ApiProperty({ type: String })
  public readonly delegate!: Address;
  @ApiProperty({ type: String })
  public readonly token!: Address;
  @ApiProperty({
    ...SpendingLimitTokenMetadataSchema,
    nullable: true,
    description: 'Metadata of `token`; null when it could not be resolved',
  })
  public readonly tokenMetadata!: Token | null;
}

const PendingSpendingLimitChangeSchema = {
  oneOf: [
    { $ref: getSchemaPath(EnableModuleChangeDto) },
    { $ref: getSchemaPath(AddDelegateChangeDto) },
    { $ref: getSchemaPath(RemoveDelegateChangeDto) },
    { $ref: getSchemaPath(SetAllowanceChangeDto) },
    { $ref: getSchemaPath(ResetAllowanceChangeDto) },
    { $ref: getSchemaPath(DeleteAllowanceChangeDto) },
  ],
  discriminator: {
    propertyName: 'kind',
    mapping: {
      [PendingSpendingLimitChangeKind.EnableModule]: getSchemaPath(
        EnableModuleChangeDto,
      ),
      [PendingSpendingLimitChangeKind.AddDelegate]:
        getSchemaPath(AddDelegateChangeDto),
      [PendingSpendingLimitChangeKind.RemoveDelegate]: getSchemaPath(
        RemoveDelegateChangeDto,
      ),
      [PendingSpendingLimitChangeKind.SetAllowance]: getSchemaPath(
        SetAllowanceChangeDto,
      ),
      [PendingSpendingLimitChangeKind.ResetAllowance]: getSchemaPath(
        ResetAllowanceChangeDto,
      ),
      [PendingSpendingLimitChangeKind.DeleteAllowance]: getSchemaPath(
        DeleteAllowanceChangeDto,
      ),
    },
  },
};

@ApiExtraModels(
  EnableModuleChangeDto,
  AddDelegateChangeDto,
  RemoveDelegateChangeDto,
  SetAllowanceChangeDto,
  ResetAllowanceChangeDto,
  DeleteAllowanceChangeDto,
)
export class PendingSpendingLimitDataDto implements PendingSpendingLimitData {
  @ApiProperty({
    type: String,
    description: 'The AllowanceModule deployment holding this state',
  })
  public readonly module!: Address;
  @ApiProperty({
    type: 'array',
    items: PendingSpendingLimitChangeSchema,
    description: 'The AllowanceModule calls this transaction decodes to',
  })
  public readonly changes!: Array<PendingSpendingLimitChange>;
}

/** The `queued-transaction` item; keeps the schema name clients generate. */
@ApiExtraModels(ModuleEnforcementDto, PendingSpendingLimitDataDto)
export class PendingPolicyDto implements PendingQueuedPolicy {
  @ApiProperty({ enum: ['queued-transaction'] })
  public readonly kind!: 'queued-transaction';
  @ApiProperty({ enum: [PolicyType.SpendingLimit] })
  public readonly type!: PolicyType;
  @ApiProperty({ type: ModuleEnforcementDto })
  public readonly enforcement!: ModuleEnforcement;
  @ApiProperty({
    description: 'The queued transaction this change was found in',
  })
  public readonly safeTxHash!: Hex;
  @ApiProperty()
  public readonly nonce!: number;
  @ApiProperty()
  public readonly confirmations!: number;
  @ApiProperty()
  public readonly confirmationsRequired!: number;
  @ApiProperty({ description: 'Unix seconds the transaction was proposed at' })
  public readonly proposedAt!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The owner or delegate who proposed the transaction, if known',
  })
  public readonly proposer!: Address | null;
  @ApiProperty({ type: PendingSpendingLimitDataDto })
  public readonly data!: PendingSpendingLimitData;
  @ApiProperty({
    type: SafeRefDto,
    description: 'The Safe the change is queued on',
  })
  public readonly safe!: SafeRefResponse;
}

class PendingTransactionDto {
  @ApiProperty()
  public readonly safeTxHash!: Hex;
  @ApiProperty()
  public readonly nonce!: number;
  @ApiProperty()
  public readonly confirmations!: number;
  @ApiProperty()
  public readonly confirmationsRequired!: number;
  @ApiProperty({ description: 'Unix seconds the transaction was proposed at' })
  public readonly proposedAt!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The owner or delegate who proposed the transaction, if known',
  })
  public readonly proposer!: Address | null;
}

class SetGuardChangeDto {
  @ApiProperty({ enum: [PendingGuardInstallationChangeKind.SetGuard] })
  public readonly kind!: typeof PendingGuardInstallationChangeKind.SetGuard;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The transaction guard before this call; null for none',
  })
  public readonly from!: Address | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The transaction guard after this call; null removes it',
  })
  public readonly to!: Address | null;
}

class SetModuleGuardChangeDto {
  @ApiProperty({ enum: [PendingGuardInstallationChangeKind.SetModuleGuard] })
  public readonly kind!: typeof PendingGuardInstallationChangeKind.SetModuleGuard;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The module guard before this call; null for none',
  })
  public readonly from!: Address | null;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The module guard after this call; null removes it',
  })
  public readonly to!: Address | null;
}

const PendingGuardInstallationChangeSchema = {
  oneOf: [
    { $ref: getSchemaPath(SetGuardChangeDto) },
    { $ref: getSchemaPath(SetModuleGuardChangeDto) },
  ],
  discriminator: {
    propertyName: 'kind',
    mapping: {
      [PendingGuardInstallationChangeKind.SetGuard]:
        getSchemaPath(SetGuardChangeDto),
      [PendingGuardInstallationChangeKind.SetModuleGuard]: getSchemaPath(
        SetModuleGuardChangeDto,
      ),
    },
  },
};

@ApiExtraModels(
  SetGuardChangeDto,
  SetModuleGuardChangeDto,
  PendingTransactionDto,
)
export class PendingGuardInstallationDto implements PendingGuardInstallation {
  @ApiProperty({ enum: ['guard-installation'] })
  public readonly kind!: 'guard-installation';
  @ApiProperty({ enum: Object.values(PendingGuardInstallationStatus) })
  public readonly status!: PendingGuardInstallation['status'];
  @ApiProperty({
    type: SafeRefDto,
    description: 'The Safe the transaction is queued on',
  })
  public readonly safe!: SafeRefResponse;
  @ApiProperty({
    type: 'array',
    items: PendingGuardInstallationChangeSchema,
    description:
      'The guard installation calls of the transaction, in calldata order',
  })
  public readonly changes!: Array<PendingGuardInstallationChange>;
  @ApiProperty({ type: PendingTransactionDto })
  public readonly transaction!: PendingTransactionDto;
}

@ApiExtraModels(NativeTokenMetadataDto, Erc20TokenMetadataDto)
class PendingPolicyConfigurationDto
  extends PolicyConfigurationDto
  implements PendingPolicyConfiguration
{
  @ApiProperty({
    ...SpendingLimitTokenMetadataSchema,
    nullable: true,
    description:
      'Metadata of `target` for an ERC20 transfer allowlist; null for any other configuration, or when the token could not be resolved',
  })
  public readonly tokenMetadata!: Token | null;
}

@ApiExtraModels(PendingPolicyConfigurationDto, PendingTransactionDto)
export class PendingImmediateGuardPoliciesDto
  implements PendingImmediateGuardPolicies
{
  @ApiProperty({ enum: ['immediate-guard-policies'] })
  public readonly kind!: 'immediate-guard-policies';
  @ApiProperty({ enum: Object.values(PendingImmediateGuardPoliciesStatus) })
  public readonly status!: PendingImmediateGuardPolicies['status'];
  @ApiProperty({
    type: SafeRefDto,
    description: 'The Safe the transaction is queued on',
  })
  public readonly safe!: SafeRefResponse;
  @ApiProperty({
    type: String,
    description: 'The SafePolicyGuard the policies are bound on',
  })
  public readonly guard!: Address;
  @ApiProperty({
    type: PendingPolicyConfigurationDto,
    isArray: true,
    description: 'The configurations configureImmediately binds',
  })
  public readonly configurations!: Array<PendingPolicyConfiguration>;
  @ApiProperty({ type: PendingTransactionDto })
  public readonly transaction!: PendingTransactionDto;
}

@ApiExtraModels(PendingPolicyConfigurationDto, PendingTransactionDto)
export class PendingDelayedGuardPoliciesDto
  implements PendingDelayedGuardPolicies
{
  @ApiProperty({ enum: ['delayed-guard-policies'] })
  public readonly kind!: 'delayed-guard-policies';
  @ApiProperty({
    enum: Object.values(PendingDelayedGuardPoliciesStatus),
    description:
      'draft: stored in CGW, no transaction in signing yet. configuration-in-signing: requestConfiguration is queued. pending-application: requested, waiting for or past readyAt. application-in-signing: applyConfiguration is queued and collecting signatures. application-ready: applyConfiguration is signed and can execute. expired: the application window has closed.',
  })
  public readonly status!: PendingDelayedGuardPolicies['status'];
  @ApiProperty({
    type: SafeRefDto,
    description: 'The Safe the configuration belongs to',
  })
  public readonly safe!: SafeRefResponse;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The SafePolicyGuard of the root; null for a draft',
  })
  public readonly guard!: Address | null;
  @ApiProperty({ description: 'keccak256(abi.encode(Configuration[]))' })
  public readonly root!: Hex;
  @ApiProperty({
    type: PendingPolicyConfigurationDto,
    isArray: true,
    nullable: true,
    description:
      'The configurations behind the root; null when CGW does not know them',
  })
  public readonly configurations!: Array<PendingPolicyConfiguration> | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Unix seconds of the block requestConfiguration executed in; null until the root is requested on-chain, or when the request was not indexed',
  })
  public readonly requestedAt!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Unix seconds applyConfiguration is valid from; null until the root is requested on-chain',
  })
  public readonly readyAt!: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Unix seconds the application window closes; null until the root is requested on-chain',
  })
  public readonly expiresAt!: number | null;
  @ApiProperty({
    type: PendingTransactionDto,
    nullable: true,
    description: 'The queued request or apply transaction, if any',
  })
  public readonly transaction!: PendingTransactionDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Unix seconds the change was first seen: when CGW stored its configurations, else when its queued transaction was proposed. Null for a root requested outside the wallet.',
  })
  public readonly createdAt!: number | null;
}

@ApiExtraModels(PendingTransactionDto)
export class PendingGuardPoliciesCancellationDto
  implements PendingGuardPoliciesCancellation
{
  @ApiProperty({ enum: ['guard-policies-cancellation'] })
  public readonly kind!: 'guard-policies-cancellation';
  @ApiProperty({
    enum: Object.values(PendingGuardPoliciesCancellationStatus),
    description:
      'in-signing: invalidateRoot is queued and collecting signatures. ready: invalidateRoot is signed and can execute; no delay applies.',
  })
  public readonly status!: PendingGuardPoliciesCancellation['status'];
  @ApiProperty({
    type: SafeRefDto,
    description: 'The Safe the transaction is queued on',
  })
  public readonly safe!: SafeRefResponse;
  @ApiProperty({
    type: String,
    description: 'The SafePolicyGuard of the root',
  })
  public readonly guard!: Address;
  @ApiProperty({
    description:
      'The root being cancelled. The change it stops is the delayed-guard-policies item with the same guard and root; compare the nonces of both transactions to tell which can execute.',
  })
  public readonly root!: Hex;
  @ApiProperty({
    type: PendingTransactionDto,
    description:
      'The queued cancel transaction. One cancel can cover several roots, so items can share it.',
  })
  public readonly transaction!: PendingTransactionDto;
}

/**
 * A pending item is one of five kinds, told apart by `kind`.
 */
export const PendingPolicySchema = {
  oneOf: [
    { $ref: getSchemaPath(PendingPolicyDto) },
    { $ref: getSchemaPath(PendingGuardInstallationDto) },
    { $ref: getSchemaPath(PendingImmediateGuardPoliciesDto) },
    { $ref: getSchemaPath(PendingDelayedGuardPoliciesDto) },
    { $ref: getSchemaPath(PendingGuardPoliciesCancellationDto) },
  ],
  discriminator: {
    propertyName: 'kind',
    mapping: {
      'queued-transaction': getSchemaPath(PendingPolicyDto),
      'guard-installation': getSchemaPath(PendingGuardInstallationDto),
      'immediate-guard-policies': getSchemaPath(
        PendingImmediateGuardPoliciesDto,
      ),
      'delayed-guard-policies': getSchemaPath(PendingDelayedGuardPoliciesDto),
      'guard-policies-cancellation': getSchemaPath(
        PendingGuardPoliciesCancellationDto,
      ),
    },
  },
};
