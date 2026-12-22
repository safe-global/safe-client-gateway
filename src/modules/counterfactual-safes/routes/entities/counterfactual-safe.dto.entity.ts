// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { type Address, getAddress, zeroAddress } from 'viem';
import z from 'zod';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import type { CounterfactualSafe } from '#/modules/counterfactual-safes/datasources/entities/counterfactual-safe.entity.db';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';
import { SemverSchema } from '#/validation/entities/schemas/semver.schema';
import { Uint256StringSchema } from '#/validation/entities/schemas/uint256-string.schema';

// The sentinel heads the owner list that Safe's setup() builds, so it cannot be an owner.
const SENTINEL_OWNER = getAddress('0x0000000000000000000000000000000000000001');

/**
 * Returns the reasons Safe's setup() would revert for these owners and threshold,
 * leaving the predicted address impossible to deploy.
 */
function getSetupOwnersErrors(safe: {
  address: Address;
  owners: Array<Address>;
  threshold: number;
}): Array<string> {
  const errors: Array<string> = [];
  const invalidOwners = new Set<Address>([
    zeroAddress,
    SENTINEL_OWNER,
    safe.address,
  ]);
  if (safe.owners.some((owner) => invalidOwners.has(owner))) {
    errors.push('Owners must not include the zero, sentinel or Safe address');
  }
  if (new Set(safe.owners).size !== safe.owners.length) {
    errors.push('Owners must be unique');
  }
  if (safe.threshold > safe.owners.length) {
    errors.push('Threshold must not exceed the number of owners');
  }
  return errors;
}

export const CounterfactualSafeSchema = z
  .object({
    chainId: ChainIdSchema,
    address: AddressSchema,
    factoryAddress: AddressSchema,
    masterCopy: AddressSchema,
    saltNonce: Uint256StringSchema,
    safeVersion: SemverSchema,
    threshold: z.number().int().positive(),
    owners: z.array(AddressSchema).nonempty(),
    fallbackHandler: AddressSchema.nullish(),
    to: AddressSchema.nullish(),
    data: HexSchema,
    paymentToken: AddressSchema.nullish(),
    payment: Uint256StringSchema.nullish(),
    paymentReceiver: AddressSchema.nullish(),
  })
  .superRefine((safe, ctx) => {
    for (const message of getSetupOwnersErrors(safe)) {
      ctx.addIssue({ code: 'custom', message });
    }
  });

export const CounterfactualSafesSchema = z.object({
  safes: z.array(CounterfactualSafeSchema).nonempty().max(100),
});

export class CounterfactualSafeDto
  implements z.infer<typeof CounterfactualSafeSchema>
{
  @ApiProperty({ type: String })
  public readonly chainId!: CounterfactualSafe['chainId'];

  @ApiProperty({ type: String })
  public readonly address!: CounterfactualSafe['address'];

  @ApiProperty({ type: String })
  public readonly factoryAddress!: CounterfactualSafe['factoryAddress'];

  @ApiProperty({ type: String })
  public readonly masterCopy!: CounterfactualSafe['masterCopy'];

  @ApiProperty({ type: String })
  public readonly saltNonce!: CounterfactualSafe['saltNonce'];

  @ApiProperty({ type: String })
  public readonly safeVersion!: CounterfactualSafe['safeVersion'];

  @ApiProperty({ type: Number })
  public readonly threshold!: CounterfactualSafe['threshold'];

  @ApiProperty({ type: [String] })
  public readonly owners!: CounterfactualSafe['owners'];

  @ApiPropertyOptional({ type: String, nullable: true })
  public readonly fallbackHandler?: CounterfactualSafe['fallbackHandler'];

  @ApiPropertyOptional({ type: String, nullable: true })
  public readonly to?: CounterfactualSafe['setupTo'];

  @ApiProperty({ type: String })
  public readonly data!: CounterfactualSafe['setupData'];

  @ApiPropertyOptional({ type: String, nullable: true })
  public readonly paymentToken?: CounterfactualSafe['paymentToken'];

  @ApiPropertyOptional({ type: String, nullable: true })
  public readonly payment?: CounterfactualSafe['payment'];

  @ApiPropertyOptional({ type: String, nullable: true })
  public readonly paymentReceiver?: CounterfactualSafe['paymentReceiver'];
}

export class CounterfactualSafesDto
  implements z.infer<typeof CounterfactualSafesSchema>
{
  @ApiProperty({ type: CounterfactualSafeDto, isArray: true })
  public readonly safes!: [
    CounterfactualSafeDto,
    ...Array<CounterfactualSafeDto>,
  ];
}
