// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import {
  ConflictException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import { type Address, getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import {
  emailInviteUserDtoBuilder,
  walletInviteUserDtoBuilder,
} from '#/modules/spaces/routes/members/entities/__tests__/invite-user.dto.builder';
import type { InviteUsersDto } from '#/modules/spaces/routes/members/entities/invite-users.dto.entity';
import { MembersService } from '#/modules/spaces/routes/members/members.service';
import type { SpaceInviteEmailService } from '#/modules/spaces/routes/members/space-invite-email.service';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import { userBuilder } from '#/modules/users/datasources/entities/__tests__/users.entity.db.builder';
import { invitationBuilder } from '#/modules/users/domain/entities/__tests__/invitation.builder';
import type { Invitation } from '#/modules/users/domain/entities/invitation.entity';
import type { InviteUserInput } from '#/modules/users/domain/entities/invite-user.entity';
import type { Member } from '#/modules/users/domain/entities/member.entity';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import { InviteEmailLimitExceededError } from '#/modules/users/domain/members/errors/invite-email-limit-exceeded.error';
import type { MemberEncryptionService } from '#/modules/users/domain/members/member-encryption.service';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';
import { fakeUuid } from '#/validation/entities/schemas/__tests__/uuid.builder';

const MAX_INVITES = 10;
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_COOLDOWN_SECONDS = faker.number.int({ min: 30, max: 120 });

const membersRepositoryMock = {
  findOne: vi.fn(),
  findAuthorizedMembersOrFail: vi.fn(),
  findSelfMembershipOrFail: vi.fn(),
  findOneOrFail: vi.fn(),
  inviteUsers: vi.fn(),
  renewInvite: vi.fn(),
  updateRole: vi.fn(),
  removeUser: vi.fn(),
} as MockedObject<IMembersRepository>;

/** The builders cannot carry the derived `address` — no DB column backs it. */
function memberWithAddress(
  member: ReturnType<ReturnType<typeof memberBuilder>['build']>,
  address: Address | null,
): Member {
  return { ...member, user: { ...member.user, address } };
}

const configurationServiceMock = {
  getOrThrow: vi.fn(),
} as MockedObject<IConfigurationService>;

const spaceInviteEmailServiceMock = {
  assertWithinWorkspaceEmailLimit: vi.fn(),
  enqueueInviteEmails: vi.fn(),
} as MockedObject<SpaceInviteEmailService>;

describe('MembersService', () => {
  let service: MembersService;
  let memberEncryptionServiceMock: MockedObject<MemberEncryptionService>;

  beforeEach(() => {
    vi.resetAllMocks();
    memberEncryptionServiceMock = createMockMemberEncryptionService();
    configurationServiceMock.getOrThrow.mockImplementation((key: string) => {
      switch (key) {
        case 'spaces.maxInvites':
          return MAX_INVITES;
        case 'spaces.invite.ttlMs':
          return INVITE_TTL_MS;
        case 'spaces.invite.emails.cooldownSeconds':
          return INVITE_COOLDOWN_SECONDS;
        default:
          throw new Error(`Unexpected config key: ${key}`);
      }
    });
    service = new MembersService(
      membersRepositoryMock,
      configurationServiceMock,
      spaceInviteEmailServiceMock,
      memberEncryptionServiceMock,
    );
  });

  describe('get', () => {
    it('should hide stored email for invited members when the caller is not an active admin', async () => {
      const email = fakeEmailAddress();
      const invitedMember = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'INVITED')
        .with(
          'user',
          userBuilder().with('email', email).with('status', 'PENDING').build(),
        )
        .build();
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        invitedMember,
      ]);

      await expect(service.get({ authPayload, spaceId })).resolves.toEqual({
        members: [
          {
            ...invitedMember,
            user: {
              id: invitedMember.user.id,
              status: invitedMember.user.status,
              email: null,
              address: null,
            },
          },
        ],
      });
    });

    it('should expose stored email for invited members when the caller is an active admin', async () => {
      const email = fakeEmailAddress();
      const invitedMember = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'INVITED')
        .with(
          'user',
          userBuilder().with('email', email).with('status', 'PENDING').build(),
        )
        .build();
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const callerMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .with('user', userBuilder().with('id', Number(authPayload.sub)).build())
        .build();
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        callerMember,
        invitedMember,
      ]);

      await expect(service.get({ authPayload, spaceId })).resolves.toEqual({
        members: [
          {
            ...callerMember,
            user: {
              id: callerMember.user.id,
              status: callerMember.user.status,
              email: callerMember.user.email,
              address: null,
            },
          },
          {
            ...invitedMember,
            user: {
              id: invitedMember.user.id,
              status: invitedMember.user.status,
              email,
              address: null,
            },
          },
        ],
      });
    });

    it('should expose the wallet address of an ACTIVE member to a non-admin caller', async () => {
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerMember = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'ACTIVE')
        .with('user', userBuilder().with('id', Number(authPayload.sub)).build())
        .build();
      const walletMember = memberWithAddress(
        memberBuilder()
          .with('role', 'MEMBER')
          .with('status', 'ACTIVE')
          .with(
            'user',
            userBuilder().with('email', null).with('status', 'ACTIVE').build(),
          )
          .build(),
        walletAddress,
      );
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        callerMember,
        walletMember,
      ]);

      const result = await service.get({ authPayload, spaceId });

      expect(result.members[1].user).toEqual({
        id: walletMember.user.id,
        status: walletMember.user.status,
        email: null,
        address: walletAddress,
      });
    });

    it('should hide the wallet address of an invited member when the caller is not an active admin', async () => {
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerMember = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'ACTIVE')
        .with('user', userBuilder().with('id', Number(authPayload.sub)).build())
        .build();
      const invitedWalletMember = memberWithAddress(
        memberBuilder()
          .with('role', 'MEMBER')
          .with('status', 'INVITED')
          .with(
            'user',
            userBuilder().with('email', null).with('status', 'PENDING').build(),
          )
          .build(),
        walletAddress,
      );
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        callerMember,
        invitedWalletMember,
      ]);

      const result = await service.get({ authPayload, spaceId });

      expect(result.members[1].user).toEqual({
        id: invitedWalletMember.user.id,
        status: invitedWalletMember.user.status,
        email: null,
        address: null,
      });
    });

    it('should expose the wallet address of an invited member to an active admin', async () => {
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const callerAdmin = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .with('user', userBuilder().with('id', Number(authPayload.sub)).build())
        .build();
      const invitedWalletMember = memberWithAddress(
        memberBuilder()
          .with('role', 'MEMBER')
          .with('status', 'INVITED')
          .with(
            'user',
            userBuilder().with('email', null).with('status', 'PENDING').build(),
          )
          .build(),
        walletAddress,
      );
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        callerAdmin,
        invitedWalletMember,
      ]);

      const result = await service.get({ authPayload, spaceId });

      expect(result.members[1].user).toEqual({
        id: invitedWalletMember.user.id,
        status: invitedWalletMember.user.status,
        email: null,
        address: walletAddress,
      });
    });

    it('should return null email and address for an ACTIVE member with neither', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const member = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'ACTIVE')
        .with(
          'user',
          userBuilder()
            .with('id', Number(authPayload.sub))
            .with('email', null)
            .build(),
        )
        .build();
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        member,
      ]);

      const result = await service.get({ authPayload, spaceId });

      expect(result.members[0].user).toEqual({
        id: member.user.id,
        status: member.user.status,
        email: null,
        address: null,
      });
    });

    it('should not expose extUserId in the member user', async () => {
      const invitedMember = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'INVITED')
        .with(
          'user',
          userBuilder()
            .with('extUserId', faker.string.uuid())
            .with('status', 'PENDING')
            .build(),
        )
        .build();
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findAuthorizedMembersOrFail.mockResolvedValue([
        invitedMember,
      ]);

      const result = await service.get({ authPayload, spaceId });

      expect(result.members[0].user).not.toHaveProperty('extUserId');
    });
  });

  describe('getSelfMembership', () => {
    it('should return the caller’s own wallet address even while INVITED', async () => {
      // Unlike get(), the own-row read is not gated by invite status.
      const walletAddress = getAddress(faker.finance.ethereumAddress());
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const member = memberWithAddress(
        memberBuilder()
          .with('role', 'MEMBER')
          .with('status', 'INVITED')
          .with(
            'user',
            userBuilder()
              .with('id', Number(authPayload.sub))
              .with('email', null)
              .with('status', 'PENDING')
              .build(),
          )
          .build(),
        walletAddress,
      );
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findSelfMembershipOrFail.mockResolvedValue(member);

      const result = await service.getSelfMembership({ authPayload, spaceId });

      expect(result.user).toEqual({
        id: member.user.id,
        status: member.user.status,
        email: null,
        address: walletAddress,
      });
    });

    it('should map a missing address to null', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const member = memberBuilder()
        .with('role', 'MEMBER')
        .with('status', 'ACTIVE')
        .with('user', userBuilder().with('id', Number(authPayload.sub)).build())
        .build();
      const spaceId = faker.number.int({ min: 1 });

      membersRepositoryMock.findSelfMembershipOrFail.mockResolvedValue(member);

      const result = await service.getSelfMembership({ authPayload, spaceId });

      expect(result.user).toEqual({
        id: member.user.id,
        status: member.user.status,
        email: member.user.email,
        address: null,
      });
    });
  });

  describe('inviteUser', () => {
    it('should throw when the caller is not authenticated', async () => {
      const authPayload = new AuthPayload();
      const spaceId = faker.number.int({ min: 1 });
      const inviteUsersDto: InviteUsersDto = { users: [] };

      await expect(
        service.inviteUser({ authPayload, spaceId, inviteUsersDto }),
      ).rejects.toThrow('Not authenticated');
      expect(membersRepositoryMock.findOne).not.toHaveBeenCalled();
      expect(membersRepositoryMock.inviteUsers).not.toHaveBeenCalled();
    });

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ] as const)(
      'should throw a 403 when the %s caller is not an active admin',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const spaceId = faker.number.int({ min: 1 });
        const inviteUsersDto: InviteUsersDto = { users: [] };

        membersRepositoryMock.findOne.mockResolvedValue(null);

        await expect(
          service.inviteUser({ authPayload, spaceId, inviteUsersDto }),
        ).rejects.toThrow(
          new HttpExceptionNoLog(
            'User is not an admin of this workspace',
            HttpStatus.FORBIDDEN,
          ),
        );
        expect(membersRepositoryMock.inviteUsers).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['SIWE', siweAuthPayloadDtoBuilder],
      ['OIDC', oidcAuthPayloadDtoBuilder],
    ] as const)(
      'should call inviteUsers when the %s caller is an active admin',
      async (_label, builder) => {
        const authPayload = new AuthPayload(builder().build());
        const spaceId = faker.number.int({ min: 1 });
        const inviteUsersDto: InviteUsersDto = { users: [] };
        const adminMember = memberBuilder()
          .with('role', 'ADMIN')
          .with('status', 'ACTIVE')
          .build();
        const now = new Date('2026-01-15T00:00:00Z');
        vi.useFakeTimers().setSystemTime(now);

        membersRepositoryMock.findOne.mockResolvedValue(adminMember);
        membersRepositoryMock.inviteUsers.mockResolvedValue([]);

        try {
          await expect(
            service.inviteUser({ authPayload, spaceId, inviteUsersDto }),
          ).resolves.toEqual([]);
          expect(membersRepositoryMock.findOne).toHaveBeenCalled();
          expect(membersRepositoryMock.inviteUsers).toHaveBeenCalledWith({
            actorUserId: Number(authPayload.sub),
            spaceId,
            users: [],
            inviteExpiresAt: new Date(now.getTime() + INVITE_TTL_MS),
          });
          expect(
            spaceInviteEmailServiceMock.enqueueInviteEmails,
          ).toHaveBeenCalledWith({ recipients: [], spaceId });
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it('should delegate invite email sending to the SpaceInviteEmailService', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const emailInvite = emailInviteUserDtoBuilder().build();
      const walletInvite = walletInviteUserDtoBuilder().build();
      const inviteUsersDto: InviteUsersDto = {
        users: [emailInvite, walletInvite],
      };
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();
      const spaceUuid = fakeUuid();
      const invitationFor = (invite: InviteUserInput): Invitation =>
        invitationBuilder()
          .with('spaceId', spaceId)
          .with('spaceUuid', spaceUuid)
          .with('name', invite.name)
          .with('role', invite.role)
          .with('invitedBy', Number(authPayload.sub))
          .build();
      const emailInvitation = invitationFor(emailInvite);
      const walletInvitation = invitationFor(walletInvite);
      const invitations = [emailInvitation, walletInvitation];
      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.inviteUsers.mockResolvedValue(invitations);

      // Strict: the internal numeric `spaceId` must not reach the response.
      await expect(
        service.inviteUser({ authPayload, spaceId, inviteUsersDto }),
      ).resolves.toStrictEqual([
        {
          userId: emailInvitation.userId,
          spaceUuid,
          name: emailInvite.name,
          role: emailInvite.role,
          status: 'INVITED',
          invitedBy: Number(authPayload.sub),
        },
        {
          userId: walletInvitation.userId,
          spaceUuid,
          name: walletInvite.name,
          role: walletInvite.role,
          status: 'INVITED',
          invitedBy: Number(authPayload.sub),
        },
      ]);

      expect(
        spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit,
      ).toHaveBeenCalledWith({ spaceId, emailCount: 1 });
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).toHaveBeenCalledExactlyOnceWith({
        recipients: [
          { userId: emailInvitation.userId, email: emailInvite.email },
        ],
        spaceId,
      });
    });

    it('should invite and email an invitee listed twice only once', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const emailInvite = emailInviteUserDtoBuilder().build();
      const emailDuplicate = emailInviteUserDtoBuilder()
        .with('email', emailInvite.email)
        .build();
      const walletInvite = walletInviteUserDtoBuilder().build();
      const walletDuplicate = walletInviteUserDtoBuilder()
        .with('address', walletInvite.address)
        .build();
      const emailInvitation = invitationBuilder()
        .with('spaceId', spaceId)
        .build();
      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      membersRepositoryMock.inviteUsers.mockResolvedValue([
        invitationBuilder().with('spaceId', spaceId).build(),
        emailInvitation,
      ]);

      await service.inviteUser({
        authPayload,
        spaceId,
        inviteUsersDto: {
          users: [walletInvite, emailInvite, emailDuplicate, walletDuplicate],
        },
      });

      expect(membersRepositoryMock.inviteUsers).toHaveBeenCalledWith(
        expect.objectContaining({ users: [walletInvite, emailInvite] }),
      );
      expect(
        spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit,
      ).toHaveBeenCalledWith({ spaceId, emailCount: 1 });
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).toHaveBeenCalledExactlyOnceWith({
        recipients: [
          { userId: emailInvitation.userId, email: emailInvite.email },
        ],
        spaceId,
      });
    });

    it('should invite no one when the Workspace reached its invitation email limit', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const limitError = new InviteEmailLimitExceededError();
      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit.mockRejectedValue(
        limitError,
      );

      await expect(
        service.inviteUser({
          authPayload,
          spaceId,
          inviteUsersDto: { users: [emailInviteUserDtoBuilder().build()] },
        }),
      ).rejects.toThrow(limitError);
      expect(membersRepositoryMock.inviteUsers).not.toHaveBeenCalled();
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).not.toHaveBeenCalled();
    });

    it('should email no one when the invitees could not be provisioned', async () => {
      const authPayload = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
      const failure = new DataSourceError(
        faker.lorem.sentence(),
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      membersRepositoryMock.inviteUsers.mockRejectedValue(failure);

      await expect(
        service.inviteUser({
          authPayload,
          spaceId: faker.number.int({ min: 1 }),
          inviteUsersDto: { users: [emailInviteUserDtoBuilder().build()] },
        }),
      ).rejects.toBe(failure);
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).not.toHaveBeenCalled();
    });
  });

  describe('renewInvite', () => {
    beforeEach(() => {
      membersRepositoryMock.renewInvite.mockResolvedValue(true);
    });

    it('should throw a 403 when the caller is not an active admin', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });

      membersRepositoryMock.findOne.mockResolvedValue(null);

      await expect(
        service.renewInvite({ authPayload, spaceId, userId }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not an admin of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(membersRepositoryMock.findOneOrFail).not.toHaveBeenCalled();
      expect(membersRepositoryMock.renewInvite).not.toHaveBeenCalled();
    });

    it('should propagate NotFoundException when the member does not exist', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockRejectedValue(
        new NotFoundException('Member not found.'),
      );

      await expect(
        service.renewInvite({ authPayload, spaceId, userId }),
      ).rejects.toThrow(new NotFoundException('Member not found.'));
      expect(membersRepositoryMock.renewInvite).not.toHaveBeenCalled();
    });

    it.each(['ACTIVE', 'DECLINED'] as const)(
      'should throw ConflictException without renewing when the member is %s',
      async (status) => {
        const authPayload = new AuthPayload(
          siweAuthPayloadDtoBuilder().build(),
        );
        const spaceId = faker.number.int({ min: 1 });
        const userId = faker.number.int({ min: 1 });
        const adminMember = memberBuilder()
          .with('role', 'ADMIN')
          .with('status', 'ACTIVE')
          .build();
        const targetMember = memberBuilder().with('status', status).build();

        membersRepositoryMock.findOne.mockResolvedValue(adminMember);
        membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);

        await expect(
          service.renewInvite({ authPayload, spaceId, userId }),
        ).rejects.toThrow(
          new ConflictException('Only a pending invitation can be renewed.'),
        );
        expect(membersRepositoryMock.renewInvite).not.toHaveBeenCalled();
      },
    );

    it('should renew the invite and return the preserved invitation metadata', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const spaceUuid = fakeUuid();
      const targetMember = memberBuilder()
        .with('status', 'INVITED')
        .with('role', 'MEMBER')
        .with('space', { id: spaceId, uuid: spaceUuid } as Space)
        .build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();
      const now = new Date('2026-01-15T00:00:00Z');
      vi.useFakeTimers().setSystemTime(now);

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);

      try {
        await expect(
          service.renewInvite({ authPayload, spaceId, userId }),
        ).resolves.toEqual({
          userId,
          spaceUuid,
          name: targetMember.name,
          role: targetMember.role,
          status: 'INVITED',
          invitedBy: targetMember.invitedBy,
        });
        expect(membersRepositoryMock.renewInvite).toHaveBeenCalledWith({
          memberId: targetMember.id,
          inviteExpiresAt: new Date(now.getTime() + INVITE_TTL_MS),
          notRenewedSince: new Date(
            now.getTime() - INVITE_COOLDOWN_SECONDS * 1_000,
          ),
          spaceId,
          spaceUuid,
          targetUserId: userId,
          actorUserId: Number(authPayload.sub),
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('should load the member with its user relation', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const targetMember = memberBuilder().with('status', 'INVITED').build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);

      await service.renewInvite({ authPayload, spaceId, userId });

      expect(membersRepositoryMock.findOneOrFail).toHaveBeenCalledWith(
        { user: { id: userId }, space: { id: spaceId } },
        { user: true, space: true },
      );
    });

    it('should enqueue the invite email again when the invited member has an email', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const email = fakeEmailAddress();
      const targetMember = memberBuilder()
        .with('status', 'INVITED')
        .with('role', 'MEMBER')
        .with('user', userBuilder().with('email', email).build())
        .build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);

      await service.renewInvite({ authPayload, spaceId, userId });

      expect(
        spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit,
      ).toHaveBeenCalledWith({ spaceId, emailCount: 1 });
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).toHaveBeenCalledExactlyOnceWith({
        recipients: [{ userId, email }],
        spaceId,
      });
    });

    it('should not renew when the Workspace reached its invitation email limit', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const targetMember = memberBuilder()
        .with('status', 'INVITED')
        .with('user', userBuilder().with('email', fakeEmailAddress()).build())
        .build();
      const limitError = new InviteEmailLimitExceededError();
      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);
      spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit.mockRejectedValue(
        limitError,
      );

      await expect(
        service.renewInvite({ authPayload, spaceId, userId }),
      ).rejects.toThrow(limitError);
      expect(membersRepositoryMock.renewInvite).not.toHaveBeenCalled();
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).not.toHaveBeenCalled();
    });

    it('should decrypt the stored member name for the returned invitation', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const email = fakeEmailAddress();
      const ciphertextName = `kms:v1:${faker.string.hexadecimal()}`;
      const plaintextName = faker.person.fullName();
      const targetMember = memberBuilder()
        .with('status', 'INVITED')
        .with('role', 'MEMBER')
        .with('name', ciphertextName)
        .with('user', userBuilder().with('email', email).build())
        .with('space', { id: spaceId, uuid: fakeUuid() } as Space)
        .build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);
      memberEncryptionServiceMock.decryptName.mockResolvedValue(plaintextName);

      const result = await service.renewInvite({
        authPayload,
        spaceId,
        userId,
      });

      expect(memberEncryptionServiceMock.decryptName).toHaveBeenCalledWith(
        spaceId,
        ciphertextName,
      );
      expect(result.name).toBe(plaintextName);
    });

    it('should not enqueue a renewal email when the invited member has no email', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const targetMember = memberBuilder()
        .with('status', 'INVITED')
        .with('role', 'MEMBER')
        .with('user', userBuilder().with('email', null).build())
        .build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);

      await service.renewInvite({ authPayload, spaceId, userId });

      expect(membersRepositoryMock.renewInvite).toHaveBeenCalledTimes(1);
      expect(
        spaceInviteEmailServiceMock.assertWithinWorkspaceEmailLimit,
      ).toHaveBeenCalledWith({ spaceId, emailCount: 0 });
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).not.toHaveBeenCalled();
    });

    it('should throw 429 and not enqueue an email when the invite was renewed recently', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });
      const targetMember = memberBuilder().with('status', 'INVITED').build();
      const adminMember = memberBuilder()
        .with('role', 'ADMIN')
        .with('status', 'ACTIVE')
        .build();

      membersRepositoryMock.findOne.mockResolvedValue(adminMember);
      membersRepositoryMock.findOneOrFail.mockResolvedValue(targetMember);
      membersRepositoryMock.renewInvite.mockResolvedValue(false);

      await expect(
        service.renewInvite({ authPayload, spaceId, userId }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Invitation was renewed recently. Try again later.',
          HttpStatus.TOO_MANY_REQUESTS,
        ),
      );
      expect(
        spaceInviteEmailServiceMock.enqueueInviteEmails,
      ).not.toHaveBeenCalled();
    });
  });

  describe.each([
    [
      'updateRole',
      (args: { authPayload: AuthPayload; spaceId: number; userId: number }) =>
        service.updateRole({ ...args, updateRoleDto: { role: 'MEMBER' } }),
      (): MockedObject<IMembersRepository>['updateRole'] =>
        membersRepositoryMock.updateRole,
    ],
    [
      'removeUser',
      (args: { authPayload: AuthPayload; spaceId: number; userId: number }) =>
        service.removeUser(args),
      (): MockedObject<IMembersRepository>['removeUser'] =>
        membersRepositoryMock.removeUser,
    ],
  ] as const)('%s', (_name, call, repositoryMethod) => {
    it('should throw a 403 when the caller is not an active admin', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });

      membersRepositoryMock.findOne.mockResolvedValue(null);

      await expect(call({ authPayload, spaceId, userId })).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not an admin of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(repositoryMethod()).not.toHaveBeenCalled();
    });

    it('should delegate to the repository when the caller is an active admin', async () => {
      const authPayload = new AuthPayload(siweAuthPayloadDtoBuilder().build());
      const spaceId = faker.number.int({ min: 1 });
      const userId = faker.number.int({ min: 1 });

      membersRepositoryMock.findOne.mockResolvedValue(
        memberBuilder().with('role', 'ADMIN').with('status', 'ACTIVE').build(),
      );
      repositoryMethod().mockResolvedValue(undefined);

      await expect(
        call({ authPayload, spaceId, userId }),
      ).resolves.toBeUndefined();

      expect(membersRepositoryMock.findOne).toHaveBeenCalledWith({
        user: { id: Number(authPayload.sub) },
        space: { id: spaceId },
        status: 'ACTIVE',
        role: 'ADMIN',
      });
      expect(repositoryMethod()).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: Number(authPayload.sub),
          spaceId,
          userId,
        }),
      );
    });
  });
});
