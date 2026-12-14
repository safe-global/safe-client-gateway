// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';

export class ConfigurationRequestsUsageDto {
  @ApiProperty({
    description:
      'The policy configuration requests the Workspace stores, across all its Safes and statuses',
  })
  public readonly stored!: number;
  @ApiProperty({
    description:
      'The most the Workspace may store; storing another is refused once `stored` reaches it',
  })
  public readonly limit!: number;
}
