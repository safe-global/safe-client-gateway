// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import type { Hex } from 'viem';
import type { SafePolicyGuardConfiguration } from '#/modules/policies/domain/entities/safe-policy-guard-configuration.entity';
import { PolicyConfigurationDto } from '#/modules/policies/routes/entities/create-policy-configuration-request.dto.entity';

/** The configurations CGW stored behind one root of a Safe in a Space. */
export class PolicyConfigurationRequestDto
  implements Pick<SafePolicyGuardConfiguration, 'root' | 'configurations'>
{
  @ApiProperty({
    description:
      'The stored configuration root, keccak256(abi.encode(Configuration[]))',
  })
  public readonly root!: Hex;
  @ApiProperty({
    type: PolicyConfigurationDto,
    isArray: true,
    minItems: 1,
    description:
      'The configurations behind the root, in the order the root hashes them',
  })
  public readonly configurations!: SafePolicyGuardConfiguration['configurations'];
}
