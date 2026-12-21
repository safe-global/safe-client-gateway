// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  HttpStatus,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { In, MoreThan } from 'typeorm';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { spaceBuilder } from '#/modules/spaces/domain/entities/__tests__/space.entity.db.builder';
import { ExperimentalFeatures } from '#/modules/spaces/domain/entities/experimental-feature.entity';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import type { ISpaceSetupsRepository } from '#/modules/spaces/domain/setup/space-setups.repository.interface';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { SpacesService } from '#/modules/spaces/routes/spaces.service';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import { userBuilder } from '#/modules/users/datasources/entities/__tests__/users.entity.db.builder';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import type { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import type { Wallet } from '#/modules/wallets/datasources/entities/wallets.entity.db';
import { createMockWalletEncryptionService } from '#/modules/wallets/domain/__tests__/wallet-encryption.service.mock';
import type { WalletEncryptionService } from '#/modules/wallets/domain/wallet-encryption.service';
import type { IWalletsRepository } from '#/modules/wallets/domain/wallets.repository.interface';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

const spacesRepositoryMock = {
  create: vi.fn(),
  find: vi.fn(),
  findOneOrFail: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
} as MockedObject<ISpacesRepository>;

const membersRepositoryMock = {
  find: vi.fn(),
  findOne: vi.fn(),
} as MockedObject<IMembersRepository>;

const spaceSafesRepositoryMock = {
  countSeatsBySpaceIds: vi.fn(),
} as MockedObject<ISpaceSafesRepository>;

const usersRepositoryMock = {
  findOneOrFail: vi.fn(),
  activateIfPending: vi.fn(),
  findEmailsByIds: vi.fn(),
} as MockedObject<IUsersRepository>;

const walletsRepositoryMock = {
  find: vi.fn(),
} as MockedObject<IWalletsRepository>;

const spaceSetupsRepositoryMock = {
  findStatusesBySpaceIds: vi.fn(),
} as MockedObject<ISpaceSetupsRepository>;

describe('SpacesService', () => {
  let service: SpacesService;
  let walletEncryptionServiceMock: MockedObject<WalletEncryptionService>;
  let spaceEncryptionServiceMock: ReturnType<
    typeof createMockSpaceEncryptionService
  >;
  let memberEncryptionServiceMock: ReturnType<
    typeof createMockMemberEncryptionService
  >;

  beforeEach(() => {
    vi.resetAllMocks();
    // Created after resetAllMocks so the passthrough implementations survive.
    walletEncryptionServiceMock = createMockWalletEncryptionService();
    spaceEncryptionServiceMock = createMockSpaceEncryptionService();
    memberEncryptionServiceMock = createMockMemberEncryptionService();
    spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(new Map());
    spaceSetupsRepositoryMock.findStatusesBySpaceIds.mockResolvedValue(
      new Map(),
    );
    service = new SpacesService(
      usersRepositoryMock,
      spacesRepositoryMock,
      membersRepositoryMock,
      spaceSafesRepositoryMock,
      walletsRepositoryMock,
      walletEncryptionServiceMock,
      spaceEncryptionServiceMock,
      memberEncryptionServiceMock,
      spaceSetupsRepositoryMock,
    );
  });

  describe('getActiveOrInvitedSpaces', () => {
    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should return spaces for %s user', async (_label, builder) => {
      const authPayload = new AuthPayload(builder().build());
      const userId = Number(authPayload.sub);
      const user = userBuilder().with('id', userId).build();
      const space = spaceBuilder().build();
      const member = memberBuilder()
        .with('user', user)
        .with('space', space)
        .build();

      membersRepositoryMock.find.mockResolvedValue([member]);

      const mockSpace = spaceBuilder()
        .with('id', space.id)
        .with('name', space.name)
        .with('members', [member])
        .build();

      spacesRepositoryMock.find.mockResolvedValue([mockSpace]);
      spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(
        new Map([[space.id, 3]]),
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      expect(result).toEqual([
        {
          uuid: mockSpace.uuid,
          name: space.name,
          experimentalFeatures: mockSpace.experimentalFeatures,
          members: [member],
          memberCount: 1,
          safeCount: 3,
          setupStatus: null,
        },
      ]);
      expect(spacesRepositoryMock.find).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            members: expect.objectContaining({
              inviteExpiresAt: true,
            }),
          }),
        }),
      );
    });

    it('should return the space experimental features', async () => {
      const features = [faker.helpers.arrayElement(ExperimentalFeatures)];
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const user = userBuilder().with('id', Number(authPayload.sub)).build();
      const space = spaceBuilder().build();
      const member = memberBuilder()
        .with('user', user)
        .with('space', space)
        .build();

      membersRepositoryMock.find.mockResolvedValue([member]);

      const mockSpace = spaceBuilder()
        .with('id', space.id)
        .with('name', space.name)
        .with('members', [member])
        .with('experimentalFeatures', features)
        .build();

      spacesRepositoryMock.find.mockResolvedValue([mockSpace]);
      spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(
        new Map([[space.id, 0]]),
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      expect(result[0].experimentalFeatures).toStrictEqual(features);
      expect(spacesRepositoryMock.find).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({ experimentalFeatures: true }),
        }),
      );
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should only include non-expired invited spaces for %s user',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const userId = Number(authPayload.sub);

        membersRepositoryMock.find.mockResolvedValue([]);

        await service.getActiveOrInvitedSpaces(authPayload);

        expect(membersRepositoryMock.find).toHaveBeenCalledWith({
          where: [
            { user: { id: userId }, status: 'ACTIVE' },
            {
              user: { id: userId },
              status: 'INVITED',
              inviteExpiresAt: MoreThan(expect.any(Date)),
            },
          ],
          relations: { space: true },
        });
      },
    );

    // The query must find ALL of the user's spaces, so every `where` clause
    // filters by user + status only. If a clause also filtered by `space`, the
    // user's other spaces would be silently excluded.
    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should query memberships by user without filtering by space for %s user',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const userId = Number(authPayload.sub);

        membersRepositoryMock.find.mockResolvedValue([]);

        await service.getActiveOrInvitedSpaces(authPayload);

        const where = membersRepositoryMock.find.mock.calls[0][0]?.where;
        const clauses = Array.isArray(where) ? where : [where];

        expect(clauses.length).toBeGreaterThan(0);
        for (const clause of clauses) {
          expect(clause).toMatchObject({ user: { id: userId } });
          expect(clause).not.toHaveProperty('space');
        }
      },
    );

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should return safeCount 0 when %s space has no safes',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const userId = Number(authPayload.sub);
        const space = spaceBuilder().build();
        const member = memberBuilder()
          .with('user', userBuilder().with('id', userId).build())
          .with('space', space)
          .build();

        membersRepositoryMock.find.mockResolvedValue([member]);
        spacesRepositoryMock.find.mockResolvedValue([
          spaceBuilder().with('id', space.id).with('members', []).build(),
        ]);

        const result = await service.getActiveOrInvitedSpaces(authPayload);

        expect(result).toHaveLength(1);
        expect(result[0].safeCount).toBe(0);
      },
    );

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should return empty array when %s user has no memberships',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());

        membersRepositoryMock.find.mockResolvedValue([]);

        const result = await service.getActiveOrInvitedSpaces(authPayload);

        expect(result).toEqual([]);
        expect(spacesRepositoryMock.find).not.toHaveBeenCalled();
      },
    );

    // Seats are the repository's own count: a Safe on several chains takes one,
    // which `space-safes.repository.integration.spec.ts` proves against a
    // database. What belongs here is that the listing asks for the spaces it
    // loaded and reports what comes back.
    it('reports the seats the repository counts for each space', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const userId = Number(authPayload.sub);
      const space = spaceBuilder().build();
      const member = memberBuilder()
        .with('user', userBuilder().with('id', userId).build())
        .with('space', space)
        .build();
      const seats = faker.number.int({ min: 1, max: 5 });

      membersRepositoryMock.find.mockResolvedValue([member]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder().with('id', space.id).with('members', []).build(),
      ]);
      spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(
        new Map([[space.id, seats]]),
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      expect(result[0].safeCount).toBe(seats);
      expect(
        spaceSafesRepositoryMock.countSeatsBySpaceIds,
      ).toHaveBeenCalledExactlyOnceWith([space.id]);
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should return multiple spaces with correct safeCount for %s user',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const userId = Number(authPayload.sub);
        const user = userBuilder().with('id', userId).build();
        const space1 = spaceBuilder().build();
        const space2 = spaceBuilder().build();
        const member1 = memberBuilder()
          .with('user', user)
          .with('space', space1)
          .with('status', 'ACTIVE')
          .build();
        const member2 = memberBuilder()
          .with('user', user)
          .with('space', space2)
          .with('status', 'INVITED')
          .build();

        membersRepositoryMock.find.mockResolvedValue([member1, member2]);
        spacesRepositoryMock.find.mockResolvedValue([
          spaceBuilder().with('id', space1.id).with('members', []).build(),
          spaceBuilder().with('id', space2.id).with('members', []).build(),
        ]);
        spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(
          new Map([
            [space1.id, 2],
            [space2.id, 1],
          ]),
        );

        const result = await service.getActiveOrInvitedSpaces(authPayload);

        expect(result).toHaveLength(2);
        expect(result[0].safeCount).toBe(2);
        expect(result[1].safeCount).toBe(1);
      },
    );

    it('should populate invitedByName with wallet address for INVITED member', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();
      const walletAddress = getAddress(faker.finance.ethereumAddress());

      const caller = userBuilder().with('id', callerUserId).build();
      const inviter = userBuilder().with('id', inviterUserId).build();
      const space = spaceBuilder().build();

      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();
      const inviterMember = memberBuilder()
        .with('user', inviter)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('invitedBy', null)
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', space.name)
          .with('members', [inviterMember, callerMember])
          .build(),
      ]);
      walletsRepositoryMock.find.mockResolvedValue([
        { address: walletAddress, user: { id: inviterUserId } } as Wallet,
      ]);

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      const invitedMember = result[0].members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedMember).toEqual(
        expect.objectContaining({
          invitedByName: walletAddress,
        }),
      );
    });

    it('should decrypt an encrypted inviter wallet address for invitedByName', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();
      const walletAddress = getAddress(faker.finance.ethereumAddress());

      const caller = userBuilder().with('id', callerUserId).build();
      const inviter = userBuilder().with('id', inviterUserId).build();
      const space = spaceBuilder().build();

      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();
      const inviterMember = memberBuilder()
        .with('user', inviter)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('invitedBy', null)
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', space.name)
          .with('members', [inviterMember, callerMember])
          .build(),
      ]);
      const encryptedAddress = `kms:v1:${faker.string.alphanumeric(16)}`;
      walletsRepositoryMock.find.mockResolvedValue([
        {
          address: encryptedAddress,
          user: { id: inviterUserId },
        } as Wallet,
      ]);
      walletEncryptionServiceMock.decryptAddress.mockResolvedValue(
        walletAddress,
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      expect(walletEncryptionServiceMock.decryptAddress).toHaveBeenCalledWith(
        inviterUserId,
        encryptedAddress,
      );
      const invitedMember = result[0].members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedMember).toEqual(
        expect.objectContaining({ invitedByName: walletAddress }),
      );
    });
    it('should hide the member roster but expose counts to a pending member', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const caller = userBuilder().with('id', callerUserId).build();
      const otherUser = userBuilder().with('id', faker.number.int()).build();
      const space = spaceBuilder().build();

      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'INVITED')
        .build();
      const otherMember = memberBuilder()
        .with('user', otherUser)
        .with('space', space)
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('members', [callerMember, otherMember])
          .build(),
      ]);
      spaceSafesRepositoryMock.countSeatsBySpaceIds.mockResolvedValue(
        new Map([[space.id, 2]]),
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      // Only the caller's own row is exposed, not the other members' data.
      expect(result[0].members).toHaveLength(1);
      expect(result[0].members[0].user.id).toBe(callerUserId);
      // ...but the counts reflect the full space (memberCount is ACTIVE only,
      // so the pending caller themselves is not counted).
      expect(result[0].memberCount).toBe(1);
      expect(result[0].safeCount).toBe(2);
    });

    it('should populate invitedByName with email for OIDC inviter (no wallet)', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();
      const inviterEmail = faker.internet.email().toLowerCase();

      const caller = userBuilder().with('id', callerUserId).build();
      const inviter = userBuilder().with('id', inviterUserId).build();
      const space = spaceBuilder().build();

      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();
      const inviterMember = memberBuilder()
        .with('user', inviter)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('invitedBy', null)
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', space.name)
          .with('members', [inviterMember, callerMember])
          .build(),
      ]);
      walletsRepositoryMock.find.mockResolvedValue([]);
      usersRepositoryMock.findEmailsByIds.mockResolvedValue(
        new Map([[inviterUserId, inviterEmail]]),
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      const invitedMember = result[0].members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedMember).toEqual(
        expect.objectContaining({
          invitedByName: inviterEmail,
        }),
      );
    });

    it('should not populate invitedByName when inviter left the space', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();

      const caller = userBuilder().with('id', callerUserId).build();
      const space = spaceBuilder().build();

      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', space.name)
          .with('members', [callerMember])
          .build(),
      ]);

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      const invitedMember = result[0].members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedMember).not.toHaveProperty('invitedByName');
      expect(walletsRepositoryMock.find).not.toHaveBeenCalled();
      expect(usersRepositoryMock.findEmailsByIds).not.toHaveBeenCalled();
    });

    it('should not leak invitedByName across spaces when inviter is only a member of one', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();
      const walletAddress = getAddress(faker.finance.ethereumAddress());

      const caller = userBuilder().with('id', callerUserId).build();
      const inviter = userBuilder().with('id', inviterUserId).build();
      const spaceA = spaceBuilder().build();
      const spaceB = spaceBuilder().build();

      // Space A: inviter is still a member → invitedByName should be populated
      const callerMemberA = memberBuilder()
        .with('user', caller)
        .with('space', spaceA)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();
      const inviterMemberA = memberBuilder()
        .with('user', inviter)
        .with('space', spaceA)
        .with('status', 'ACTIVE')
        .with('invitedBy', null)
        .build();

      // Space B: inviter has left → invitedByName must NOT be populated
      const callerMemberB = memberBuilder()
        .with('user', caller)
        .with('space', spaceB)
        .with('status', 'INVITED')
        .with('invitedBy', inviterUserId)
        .build();

      membersRepositoryMock.find.mockResolvedValue([
        callerMemberA,
        callerMemberB,
      ]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', spaceA.id)
          .with('uuid', spaceA.uuid)
          .with('name', spaceA.name)
          .with('members', [inviterMemberA, callerMemberA])
          .build(),
        spaceBuilder()
          .with('id', spaceB.id)
          .with('uuid', spaceB.uuid)
          .with('name', spaceB.name)
          .with('members', [callerMemberB]) // inviter is NOT a member here
          .build(),
      ]);
      walletsRepositoryMock.find.mockResolvedValue([
        { address: walletAddress, user: { id: inviterUserId } } as Wallet,
      ]);

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      // Space A: inviter present → invitedByName populated
      const spaceAResult = result.find((s) => s.uuid === spaceA.uuid)!;
      const invitedInA = spaceAResult.members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedInA).toEqual(
        expect.objectContaining({ invitedByName: walletAddress }),
      );

      // Space B: inviter absent → invitedByName must NOT leak from Space A
      const spaceBResult = result.find((s) => s.uuid === spaceB.uuid)!;
      const invitedInB = spaceBResult.members.find(
        (m) => m.status === 'INVITED',
      );
      expect(invitedInB).not.toHaveProperty('invitedByName');
    });

    it('should not populate invitedByName for ACTIVE members even when invitedBy is set', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const inviterUserId = faker.number.int();

      const caller = userBuilder().with('id', callerUserId).build();
      const inviter = userBuilder().with('id', inviterUserId).build();
      const space = spaceBuilder().build();

      // Caller previously accepted the invite — ACTIVE but invitedBy is still set
      const callerMember = memberBuilder()
        .with('user', caller)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('invitedBy', inviterUserId)
        .build();
      const inviterMember = memberBuilder()
        .with('user', inviter)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('invitedBy', null)
        .build();

      membersRepositoryMock.find.mockResolvedValue([callerMember]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', space.name)
          .with('members', [inviterMember, callerMember])
          .build(),
      ]);

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      const activeCaller = result[0].members.find(
        (m) => m.user.id === callerUserId,
      );
      expect(activeCaller).not.toHaveProperty('invitedByName');
      expect(walletsRepositoryMock.find).not.toHaveBeenCalled();
      expect(usersRepositoryMock.findEmailsByIds).not.toHaveBeenCalled();
    });

    it('should throw UnauthorizedException for unauthenticated payload', async () => {
      const authPayload = new AuthPayload();

      await expect(
        service.getActiveOrInvitedSpaces(authPayload),
      ).rejects.toThrow(UnauthorizedException);

      expect(membersRepositoryMock.find).not.toHaveBeenCalled();
    });

    it('should decrypt the space name and member display names before mapping the response', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const userId = Number(authPayload.sub);
      const user = userBuilder().with('id', userId).build();
      const space = spaceBuilder().build();
      const encryptedMemberName = `kms:v1:${faker.string.alphanumeric(16)}`;
      const encryptedSpaceName = `kms:v1:${faker.string.alphanumeric(16)}`;
      const decryptedSpaceName = faker.lorem.words();
      const decryptedMemberName = faker.person.fullName();
      const member = memberBuilder()
        .with('user', user)
        .with('space', space)
        .with('status', 'ACTIVE')
        .with('name', encryptedMemberName)
        .build();

      membersRepositoryMock.find.mockResolvedValue([member]);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('name', encryptedSpaceName)
          .with('members', [member])
          .build(),
      ]);
      spaceEncryptionServiceMock.decryptSpaces.mockImplementation(
        (spaces: Array<{ id: number; name: string }>) =>
          Promise.resolve(
            spaces.map((s) => ({ ...s, name: decryptedSpaceName })),
          ),
      );
      memberEncryptionServiceMock.decryptName.mockResolvedValue(
        decryptedMemberName,
      );

      const result = await service.getActiveOrInvitedSpaces(authPayload);

      expect(result[0].name).toBe(decryptedSpaceName);
      expect(result[0].members[0].name).toBe(decryptedMemberName);
      expect(memberEncryptionServiceMock.decryptName).toHaveBeenCalledWith(
        space.id,
        encryptedMemberName,
      );
      expect(JSON.stringify(result)).not.toContain('kms:v1:');
    });
  });

  describe('getActiveOrInvitedSpace', () => {
    const notAMember = new HttpExceptionNoLog(
      'User is not a member of this workspace',
      HttpStatus.FORBIDDEN,
    );

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should return a space by ID for %s user', async (_label, builder) => {
      const authPayload = new AuthPayload(builder().build());
      const userId = Number(authPayload.sub);
      const space = spaceBuilder().with('members', []).build();
      const member = memberBuilder()
        .with('user', userBuilder().with('id', userId).build())
        .with('space', space)
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(member);
      spacesRepositoryMock.find.mockResolvedValue([space]);

      const result = await service.getActiveOrInvitedSpace(
        space.id,
        authPayload,
      );

      expect(result.uuid).toBe(space.uuid);
      expect(spacesRepositoryMock.find).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: In([space.id]) } }),
      );
    });

    it('should check the membership of the user in the requested space only', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const userId = Number(authPayload.sub);
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findOne.mockResolvedValue(null);

      await expect(
        service.getActiveOrInvitedSpace(spaceId, authPayload),
      ).rejects.toThrow(notAMember);

      expect(membersRepositoryMock.findOne).toHaveBeenCalledWith([
        { user: { id: userId }, space: { id: spaceId }, status: 'ACTIVE' },
        {
          user: { id: userId },
          space: { id: spaceId },
          status: 'INVITED',
          inviteExpiresAt: MoreThan(expect.any(Date)),
        },
      ]);
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should throw a 403 without reading the space when the %s user has no live membership',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());

        membersRepositoryMock.findOne.mockResolvedValue(null);

        await expect(
          service.getActiveOrInvitedSpace(
            faker.number.int({ min: 1 }),
            authPayload,
          ),
        ).rejects.toThrow(notAMember);
        expect(spacesRepositoryMock.find).not.toHaveBeenCalled();
      },
    );

    it('should hide the member roster from an invitee', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerUserId = Number(authPayload.sub);
      const space = spaceBuilder().build();
      const callerMember = memberBuilder()
        .with('user', userBuilder().with('id', callerUserId).build())
        .with('space', space)
        .with('status', 'INVITED')
        .build();
      const otherMember = memberBuilder()
        .with('user', userBuilder().build())
        .with('space', space)
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(callerMember);
      spacesRepositoryMock.find.mockResolvedValue([
        spaceBuilder()
          .with('id', space.id)
          .with('members', [callerMember, otherMember])
          .build(),
      ]);

      const result = await service.getActiveOrInvitedSpace(
        space.id,
        authPayload,
      );

      expect(result.members).toHaveLength(1);
      expect(result.members[0].user.id).toBe(callerUserId);
      expect(result.memberCount).toBe(1);
    });

    it('should throw a 403 when the space is deleted after the membership check', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());

      membersRepositoryMock.findOne.mockResolvedValue(memberBuilder().build());
      spacesRepositoryMock.find.mockResolvedValue([]);

      await expect(
        service.getActiveOrInvitedSpace(
          faker.number.int({ min: 1 }),
          authPayload,
        ),
      ).rejects.toThrow(notAMember);
    });
  });

  describe('create', () => {
    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should create space for %s user', async (_label, builder) => {
      const authPayload = new AuthPayload(builder().build());
      const userId = Number(authPayload.sub);
      const name = faker.word.noun();
      const repositoryResponse = {
        id: faker.number.int({ min: 1 }),
        uuid: fakeUuid(),
        name,
      };

      spacesRepositoryMock.create.mockResolvedValue(repositoryResponse);

      const result = await service.create({
        name,
        status: 'ACTIVE',
        authPayload,
      });

      expect(result).toEqual({
        uuid: repositoryResponse.uuid,
        name,
      });
      expect(usersRepositoryMock.activateIfPending).toHaveBeenCalledWith(
        userId,
      );
      expect(spacesRepositoryMock.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId }),
      );
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should activate a PENDING %s user when creating space',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const userId = Number(authPayload.sub);
        const expectedResponse = {
          id: faker.number.int({ min: 1 }),
          uuid: fakeUuid(),
          name: faker.word.noun(),
        };

        spacesRepositoryMock.create.mockResolvedValue(expectedResponse);

        await service.create({
          name: expectedResponse.name,
          status: 'ACTIVE',
          authPayload,
        });

        expect(usersRepositoryMock.activateIfPending).toHaveBeenCalledWith(
          userId,
        );
      },
    );

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])(
      'should throw NotFoundException when %s user no longer exists',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        usersRepositoryMock.findOneOrFail.mockRejectedValue(
          new NotFoundException('User not found.'),
        );

        await expect(
          service.create({
            name: faker.word.noun(),
            status: 'ACTIVE',
            authPayload,
          }),
        ).rejects.toThrow(new NotFoundException('User not found.'));
        expect(usersRepositoryMock.activateIfPending).not.toHaveBeenCalled();
        expect(spacesRepositoryMock.create).not.toHaveBeenCalled();
      },
    );

    it('should throw UnauthorizedException for unauthenticated payload', async () => {
      await expect(
        service.create({
          name: faker.word.noun(),
          status: 'ACTIVE',
          authPayload: new AuthPayload(),
        }),
      ).rejects.toThrow(UnauthorizedException);
      expect(usersRepositoryMock.findOneOrFail).not.toHaveBeenCalled();
      expect(usersRepositoryMock.activateIfPending).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should update space for %s admin', async (_label, builder) => {
      const spaceId = faker.number.int();
      const spaceUuid = fakeUuid();
      const authPayload = new AuthPayload(builder().build());
      const updatePayload = { name: faker.word.noun() };

      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      spacesRepositoryMock.update.mockResolvedValue({
        uuid: spaceUuid,
      });

      const result = await service.update({
        id: spaceId,
        updatePayload,
        authPayload,
      });

      expect(result).toEqual({ uuid: spaceUuid });
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should throw when %s user is not admin', async (_label, builder) => {
      const authPayload = new AuthPayload(builder().build());
      membersRepositoryMock.findOne.mockResolvedValue(null);

      await expect(
        service.update({
          id: faker.number.int(),
          updatePayload: { name: faker.word.noun() },
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not an admin of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });

  describe('delete', () => {
    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should delete space for %s admin', async (_label, builder) => {
      const spaceId = faker.number.int();
      const authPayload = new AuthPayload(builder().build());

      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );

      await service.delete({ id: spaceId, authPayload });

      expect(spacesRepositoryMock.delete).toHaveBeenCalledWith({
        id: spaceId,
        actorUserId: Number(authPayload.sub),
      });
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ])('should throw when %s user is not admin', async (_label, builder) => {
      const authPayload = new AuthPayload(builder().build());
      membersRepositoryMock.findOne.mockResolvedValue(null);

      await expect(
        service.delete({
          id: faker.number.int(),
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not an admin of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
    });
  });
});
