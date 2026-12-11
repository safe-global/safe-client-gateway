// SPDX-License-Identifier: FSL-1.1-MIT

import { type Server } from 'node:http';
import { faker } from '@faker-js/faker';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { type Address, getAddress } from 'viem';
import {
  initTestApplication,
  TestAppProvider,
} from '#/__tests__/test-app.provider';
import { createTestModule } from '#/__tests__/testing-module';
import { checkGuardIsApplied } from '#/__tests__/util/check-guard';
import configuration, {
  accountMutationOrigin,
} from '#/config/entities/__tests__/configuration';
import { IJwtService } from '#/datasources/jwt/jwt.service.interface';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { NotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/notifications.repository.module';
import { TestNotificationsRepositoryV2Module } from '#/modules/notifications/domain/v2/test.notification.repository.module';
import { SpacesCreationRateLimitGuard } from '#/modules/spaces/routes/guards/spaces-creation-rate-limit.guard';
import { SpaceSafesController } from '#/modules/spaces/routes/safes/space-safes.controller';
import { CHAIN_ID_MAXLENGTH } from '#/routes/common/constants';

// Shortest chainId the schema rejects.
const chainIdMinLength = CHAIN_ID_MAXLENGTH + 1;

describe('SpaceSafesController', () => {
  let app: INestApplication<Server>;
  let jwtService: IJwtService;

  beforeAll(async () => {
    vi.resetAllMocks();

    const defaultConfiguration = configuration();
    const testConfiguration = (): typeof defaultConfiguration => ({
      ...defaultConfiguration,
      features: {
        ...defaultConfiguration.features,
        auth: true,
        users: true,
      },
    });

    const moduleFixture = await createTestModule({
      config: testConfiguration,
      overridePostgresV2: false,
      guards: [
        {
          originalGuard: SpacesCreationRateLimitGuard,
          testGuard: {
            canActivate: (): true => true,
          },
        },
      ],
      modules: [
        {
          originalModule: NotificationsRepositoryV2Module,
          testModule: TestNotificationsRepositoryV2Module,
        },
      ],
    });

    jwtService = moduleFixture.get<IJwtService>(IJwtService);

    app = await new TestAppProvider().provide(moduleFixture);
    await initTestApplication(app);
  });

  afterEach(async () => {
    await app.close();
  });

  it('should require authentication for every endpoint', () => {
    const endpoints = Object.values(SpaceSafesController.prototype) as Array<
      (...args: Array<any>) => unknown
    >;

    for (const fn of endpoints) {
      checkGuardIsApplied(AuthGuard, fn);
    }
  });

  describe('POST /v1/spaces/:spaceId/safes', () => {
    it('Should create a new space safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(201);
    });

    it('Should create multiple new space safes', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const chain3 = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain3.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(201);
    });

    it('Should write addressBookItems to the space address book', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain = chainBuilder().build();
      const address = getAddress(faker.finance.ethereumAddress());
      const safeName = nameBuilder();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: nameBuilder() });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [{ chainId: chain.chainId, address }],
          addressBookItems: [
            { name: safeName, address, chainIds: [chain.chainId] },
          ],
        })
        .expect(201);

      const addressBook = await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/address-book`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200);

      expect(addressBook.body.data).toEqual([
        expect.objectContaining({
          name: safeName,
          address,
          chainIds: [chain.chainId],
        }),
      ]);
    });

    it('Should fail on duplicate space safes', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;
      const spaceSafe1 = {
        chainId: chain1.chainId,
        address: getAddress(faker.finance.ethereumAddress()),
      };
      const spaceSafe2 = {
        chainId: chain2.chainId,
        address: getAddress(faker.finance.ethereumAddress()),
      };
      const duplicatedSpaceSafe = {
        chainId: spaceSafe1.chainId,
        address: spaceSafe1.address,
      };

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [spaceSafe1, spaceSafe2, duplicatedSpaceSafe],
        })
        .expect(409)
        .expect((res) => {
          expect(res.body).toMatchObject({
            error: 'Conflict',
            statusCode: 409,
            // space_id in the PG error is the internal numeric id, not the uuid.
            message: expect.stringMatching(
              new RegExp(
                `^A SpaceSafe with the same chainId and address already exists: Key \\(chain_id, address, space_id\\)=\\(${duplicatedSpaceSafe.chainId}, ${duplicatedSpaceSafe.address}, \\d+\\) already exists\\.$`,
              ),
            ),
          });
        });
    });

    it('Should allow multiple spaces to add the same Safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const space2Name = nameBuilder();
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const createSpace2Response = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: space2Name });
      const spaceId = createSpaceResponse.body.uuid;
      const space2Id = createSpace2Response.body.uuid;
      const spaceSafe1 = {
        chainId: chain1.chainId,
        address: getAddress(faker.finance.ethereumAddress()),
      };
      const spaceSafe2 = {
        chainId: chain2.chainId,
        address: getAddress(faker.finance.ethereumAddress()),
      };
      const spaceSafe3 = {
        chainId: chain2.chainId,
        address: getAddress(faker.finance.ethereumAddress()),
      };

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [spaceSafe1, spaceSafe2],
        })
        .expect(201);
      await request(app.getHttpServer())
        .post(`/v1/spaces/${space2Id}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [spaceSafe2, spaceSafe3], // spaceSafe2 is shared between space1 and space2
        })
        .expect(201);
    });

    it('Should return a 401 if user is not authorized', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const userAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const userAccessToken = jwtService.sign(userAuthPayloadDto);
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${userAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${userAccessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('Should return a 403 for an inactive admin', async () => {
      const activeAdminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const inactiveAdminAuthPayload = siweAuthPayloadDtoBuilder().build();
      const activeAdminAccessToken = jwtService.sign(activeAdminAuthPayloadDto);
      const inactiveAdminAccessToken = jwtService.sign(
        inactiveAdminAuthPayload,
      );
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${activeAdminAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${activeAdminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/invite`)
        .set('Cookie', [`access_token=${activeAdminAccessToken}`])
        .send({
          users: [
            {
              address: getAddress(inactiveAdminAuthPayload.signer_address),
              name: faker.person.firstName(),
              role: 'ADMIN', // Admin role, but not active
            },
          ],
        });

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${inactiveAdminAccessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('Should return a 403 for a MEMBER of a space', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const memberAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const memberAccessToken = jwtService.sign(memberAuthPayloadDto);
      const spaceName = nameBuilder();
      const memberName = nameBuilder();
      const chain = chainBuilder().build();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/invite`)
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({
          users: [
            {
              address: getAddress(memberAuthPayloadDto.signer_address),
              name: memberName,
              role: 'MEMBER',
            },
          ],
        });

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/accept`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .send();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('should return a 403 if not authenticated', async () => {
      const spaceId = faker.string.uuid();
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 403 if the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 404 if space is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'Workspace not found.',
          error: 'Not Found',
        });
    });

    it('Should return a 422 if body is an empty array', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [] })
        .expect(422)
        .expect((res) => {
          expect(res.body).toMatchObject({
            statusCode: 422,
            code: 'too_small',
            minimum: 1,
            origin: 'array',
            path: ['safes'],
            message: 'Too small: expected array to have >=1 items',
          });
        });
    });

    it('Should return a 422 if any of the chainIds is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: 111,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect((res) => {
          expect(res.body).toMatchObject({
            statusCode: 422,
            code: 'invalid_type',
            expected: 'string',
            path: ['safes', 0, 'chainId'],
            message: 'Invalid input: expected string, received number',
          });
        });
    });

    it('Should return a 422 if any of the addresses is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: 'invalid-address',
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: 'Invalid address',
          path: ['safes', 0, 'address'],
        });
    });

    it('Should return a 422 if space id is bigger than the max limit', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const min = BigInt(`1${'0'.repeat(chainIdMinLength - 1)}`);
      const max = BigInt('9'.repeat(chainIdMinLength));
      const chain1 = chainBuilder()
        .with('chainId', faker.number.bigInt({ min, max }).toString())
        .build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.alpha();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: `Value must be at most ${CHAIN_ID_MAXLENGTH} characters long`,
          path: ['safes', 0, 'chainId'],
        });
    });

    it('Should return a 400 if space id is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.alpha();

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(400)
        .expect({
          message: 'Invalid space identifier',
          error: 'Bad Request',
          statusCode: 400,
        });
    });
  });

  describe('GET /spaces/:spaceId/safes', () => {
    it('Should return a list of space safes if the user is an admin', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder()
        .with('chainId', faker.string.numeric({ length: { min: 1, max: 2 } }))
        .build();
      const chain2 = chainBuilder()
        .with('chainId', faker.string.numeric({ length: { min: 3, max: 4 } }))
        .build();
      const createSpaceSafePayload = {
        safes: [
          {
            chainId: chain1.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(createSpaceSafePayload);

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect({
          safes: {
            [chain1.chainId]: [createSpaceSafePayload.safes[0].address],
            [chain2.chainId]: [
              createSpaceSafePayload.safes[1].address,
              createSpaceSafePayload.safes[2].address,
            ],
          },
        });
    });

    it('Should return a list of space safes if the user is a member', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const memberAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const memberAccessToken = jwtService.sign(memberAuthPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder()
        .with('chainId', faker.string.numeric({ length: { min: 1, max: 2 } }))
        .build();
      const chain2 = chainBuilder()
        .with('chainId', faker.string.numeric({ length: { min: 3, max: 4 } }))
        .build();
      const createSpaceSafePayload = {
        safes: [
          {
            chainId: chain1.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      // Create the admin user and the wallet
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      // Create the space
      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      // Create the member user and the wallet
      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .expect(201)
        .expect(({ body }) =>
          expect(body).toEqual({
            id: expect.any(Number),
          }),
        );

      // Invite the member user
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/invite`)
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({
          users: [
            {
              address: memberAuthPayloadDto.signer_address,
              name: faker.person.firstName(),
              role: 'MEMBER',
            },
          ],
        });

      // Accept the invite
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/accept`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .send({
          name: faker.person.firstName(),
        });

      // Create the safes
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send(createSpaceSafePayload);

      // Get the safes as a member
      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .expect(200)
        .expect({
          safes: {
            [chain1.chainId]: [createSpaceSafePayload.safes[0].address],
            [chain2.chainId]: [
              createSpaceSafePayload.safes[1].address,
              createSpaceSafePayload.safes[2].address,
            ],
          },
        });
    });

    it('Should return a 401 if user is not a member', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const userAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const userAccessToken = jwtService.sign(userAuthPayloadDto);
      const spaceName = nameBuilder();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${userAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${userAccessToken}`])
        .expect(403)
        .expect({
          message: 'User is not a member of this workspace',
          statusCode: 403,
        });
    });

    it('Should return a 403 if user is not an active or invited member', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const nonMemberAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const nonMemberAccessToken = jwtService.sign(nonMemberAuthPayloadDto);
      const spaceName = nameBuilder();

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${nonMemberAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${nonMemberAccessToken}`])
        .expect(403)
        .expect({
          message: 'User is not a member of this workspace',
          statusCode: 403,
        });
    });

    it('should return a 403 if not authenticated', async () => {
      const spaceId = faker.string.uuid();
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 403 if the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 404 if space is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'Workspace not found.',
          error: 'Not Found',
        });
    });

    it('Should return a 400 if space id is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.alpha();

      await request(app.getHttpServer())
        .get(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(400)
        .expect({
          message: 'Invalid space identifier',
          error: 'Bad Request',
          statusCode: 400,
        });
    });
  });

  describe('GET /v1/spaces/safes', () => {
    it('Should return the safes of the spaces the user is a member of, grouped by chain', async () => {
      const accessToken = jwtService.sign(siweAuthPayloadDtoBuilder().build());
      const safe = {
        chainId: faker.string.numeric({ length: { min: 1, max: 4 } }),
        address: getAddress(faker.finance.ethereumAddress()),
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);
      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: nameBuilder() });
      const spaceUuid = createSpaceResponse.body.uuid;
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceUuid}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [safe] })
        .expect(201);

      await request(app.getHttpServer())
        .get('/v1/spaces/safes')
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(200)
        .expect([{ spaceUuid, safes: { [safe.chainId]: [safe.address] } }]);
    });

    it('should return a 403 if not authenticated', async () => {
      await request(app.getHttpServer())
        .get('/v1/spaces/safes')
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });
  });

  describe('DELETE /v1/spaces/:spaceId/safes', () => {
    it('Should delete a space safe', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();
      const spaceSafes = {
        safes: [
          {
            chainId: chain.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(spaceSafes);

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(spaceSafes)
        .expect(204);
    });

    it('Should delete multiple space safes', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const chain3 = chainBuilder().build();
      const spaceSafes = {
        safes: [
          {
            chainId: chain1.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain3.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(spaceSafes);

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(spaceSafes)
        .expect(204);
    });

    it('Should return a 401 if user is not authorized', async () => {
      const adminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const adminAccessToken = jwtService.sign(adminAuthPayloadDto);
      const userAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const userAccessToken = jwtService.sign(userAuthPayloadDto);
      const spaceName = nameBuilder();
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const chain3 = chainBuilder().build();
      const spaceSafes = {
        safes: [
          {
            chainId: chain1.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain2.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
          {
            chainId: chain3.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${adminAccessToken}`]);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${userAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${adminAccessToken}`])
        .send(spaceSafes);

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${userAccessToken}`])
        .send(spaceSafes)
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('should fail if the user is not an admin', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();
      const spaceSafes = {
        safes: [
          {
            chainId: chain.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };
      const memberAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const memberAccessToken = jwtService.sign(memberAuthPayloadDto);

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${accessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      // Invite the member user
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/invite`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          users: [
            {
              address: getAddress(memberAuthPayloadDto.signer_address),
              name: faker.person.firstName(),
              role: 'MEMBER',
            },
          ],
        });
      // Accept the invite
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/accept`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .send({
          name: faker.person.firstName(),
        });

      // Create the Safe with the admin
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send(spaceSafes);

      // Try to delete the Safe with the member
      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${memberAccessToken}`])
        .send(spaceSafes)
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('Should return a 403 for an inactive admin', async () => {
      const activeAdminAuthPayloadDto = siweAuthPayloadDtoBuilder().build();
      const inactiveAdminAuthPayload = siweAuthPayloadDtoBuilder().build();
      const activeAdminAccessToken = jwtService.sign(activeAdminAuthPayloadDto);
      const inactiveAdminAccessToken = jwtService.sign(
        inactiveAdminAuthPayload,
      );
      const spaceName = nameBuilder();
      const chain = chainBuilder().build();
      const spaceSafes = {
        safes: [
          {
            chainId: chain.chainId,
            address: getAddress(faker.finance.ethereumAddress()),
          },
        ],
      };

      await request(app.getHttpServer())
        .post('/v1/users/wallet')
        .set('Origin', accountMutationOrigin)
        .set('Cookie', [`access_token=${activeAdminAccessToken}`]);

      const createSpaceResponse = await request(app.getHttpServer())
        .post('/v1/spaces')
        .set('Cookie', [`access_token=${activeAdminAccessToken}`])
        .send({ name: spaceName });
      const spaceId = createSpaceResponse.body.uuid;

      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/members/invite`)
        .set('Cookie', [`access_token=${activeAdminAccessToken}`])
        .send({
          users: [
            {
              address: getAddress(inactiveAdminAuthPayload.signer_address),
              name: faker.person.firstName(),
              role: 'ADMIN', // Admin role, but not active
            },
          ],
        });

      // Create the space Safes with the active admin
      await request(app.getHttpServer())
        .post(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${activeAdminAccessToken}`])
        .send(spaceSafes)
        .expect(201);

      // Try to delete the space Safes with the inactive admin
      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${inactiveAdminAccessToken}`])
        .send(spaceSafes)
        .expect(403)
        .expect({
          message: 'User is not an admin of this workspace',
          statusCode: 403,
        });
    });

    it('should return a 403 if not authenticated', async () => {
      const spaceId = faker.string.uuid();
      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 403 if the AuthPayload is empty', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder()
        .with('signer_address', undefined as unknown as Address)
        .build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .expect(403)
        .expect({
          statusCode: 403,
          message: 'Forbidden resource',
          error: 'Forbidden',
        });
    });

    it('Should return a 404 if space is not found', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(404)
        .expect({
          statusCode: 404,
          message: 'Workspace not found.',
          error: 'Not Found',
        });
    });

    it('Should return a 422 if body is an empty array', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({ safes: [] })
        .expect(422)
        .expect((res) => {
          expect(res.body).toMatchObject({
            statusCode: 422,
            code: 'too_small',
            minimum: 1,
            origin: 'array',
            path: ['safes'],
            message: 'Too small: expected array to have >=1 items',
          });
        });
    });

    it('Should return a 422 if any of the chainIds is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: 111,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect((res) => {
          expect(res.body).toMatchObject({
            statusCode: 422,
            code: 'invalid_type',
            expected: 'string',
            path: ['safes', 0, 'chainId'],
            message: 'Invalid input: expected string, received number',
          });
        });
    });

    it('Should return a 422 if any of the addresses is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.uuid();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: 'invalid-address',
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: 'Invalid address',
          path: ['safes', 0, 'address'],
        });
    });

    it('Should return a 422 if space id is bigger than the max limit', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const min = BigInt(`1${'0'.repeat(chainIdMinLength - 1)}`);
      const max = BigInt('9'.repeat(chainIdMinLength));
      const chain1 = chainBuilder()
        .with('chainId', faker.number.bigInt({ min, max }).toString())
        .build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.alpha();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(422)
        .expect({
          statusCode: 422,
          code: 'custom',
          message: `Value must be at most ${CHAIN_ID_MAXLENGTH} characters long`,
          path: ['safes', 0, 'chainId'],
        });
    });

    it('Should return a 400 if space id is invalid', async () => {
      const authPayloadDto = siweAuthPayloadDtoBuilder().build();
      const accessToken = jwtService.sign(authPayloadDto);
      const chain1 = chainBuilder().build();
      const chain2 = chainBuilder().build();
      const spaceId = faker.string.alpha();

      await request(app.getHttpServer())
        .delete(`/v1/spaces/${spaceId}/safes`)
        .set('Cookie', [`access_token=${accessToken}`])
        .send({
          safes: [
            {
              chainId: chain1.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
            {
              chainId: chain2.chainId,
              address: getAddress(faker.finance.ethereumAddress()),
            },
          ],
        })
        .expect(400)
        .expect({
          message: 'Invalid space identifier',
          error: 'Bad Request',
          statusCode: 400,
        });
    });
  });
});
