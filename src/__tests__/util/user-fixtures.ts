// SPDX-License-Identifier: FSL-1.1-MIT
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { Address } from 'viem';
import { accountMutationOrigin } from '#/config/entities/__tests__/configuration';
import type { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';

export async function createWalletUserSession(
  app: INestApplication,
  jwtService: IJwtService,
  signer?: Address,
): Promise<string> {
  const builder = siweAuthPayloadDtoBuilder();
  if (signer) {
    builder.with('signer_address', signer);
  }
  const auth = builder.build();
  const response = await request(app.getHttpServer())
    .post('/v1/users/wallet')
    .set('Origin', accountMutationOrigin)
    .set('Cookie', [`access_token=${jwtService.sign(auth)}`])
    .expect(201);

  return jwtService.sign({ ...auth, sub: String(response.body.id) });
}
