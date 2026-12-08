// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { z } from 'zod';
import {
  type SpaceSettings,
  SpaceSettingsUpdateSchema,
} from '#/modules/spaces/domain/entities/space-settings.entity';

export const UpdateSpaceSettingsSchema = SpaceSettingsUpdateSchema;

export class UpdateSpaceSettingsDto
  implements z.infer<typeof UpdateSpaceSettingsSchema>
{
  @ApiPropertyOptional({
    type: String,
    description:
      'Currency of all values of the Workspace. One of GET /v1/balances/supported-fiat-codes',
    example: 'EUR',
  })
  public readonly currency?: string;
}

export class SpaceSettingsDto implements SpaceSettings {
  @ApiProperty({
    type: String,
    description: 'Currency of all values of the Workspace. USD when not set',
    example: 'USD',
  })
  public readonly currency!: string;
}
