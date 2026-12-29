// SPDX-License-Identifier: FSL-1.1-MIT
import { ApiProperty } from '@nestjs/swagger';
import { RELAY_ALREADY_IN_PROGRESS_CODE } from '#/modules/relay/domain/errors/relay-already-in-progress.error';

export class RelayAlreadyInProgressResponse {
  @ApiProperty({ enum: [RELAY_ALREADY_IN_PROGRESS_CODE] })
  code!: typeof RELAY_ALREADY_IN_PROGRESS_CODE;

  @ApiProperty({
    description:
      'Human-readable description of the error. Informational only; do not parse.',
  })
  message!: string;

  @ApiProperty({ example: 409 })
  statusCode!: number;
}
