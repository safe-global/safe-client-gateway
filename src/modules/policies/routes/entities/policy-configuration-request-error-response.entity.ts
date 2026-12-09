// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  POLICY_CONFIGURATION_REQUEST_ERROR_CODES,
  type PolicyConfigurationRequestErrorCode,
} from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';

export class PolicyConfigurationRequestErrorResponse {
  @ApiPropertyOptional({
    enum: Object.values(POLICY_CONFIGURATION_REQUEST_ERROR_CODES),
    description:
      'Stable identifier of why the Safe transaction does not prove the request. Clients MUST branch on this value, not on `message`. Absent from the other 422s (invalid input, unsupported chain, unknown policy contract).',
  })
  code?: PolicyConfigurationRequestErrorCode;

  @ApiProperty({
    description:
      'Human-readable description of the error. Informational only; do not parse.',
  })
  message!: string;

  @ApiProperty({ example: 422 })
  statusCode!: number;
}
