// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import { nameBuilder } from '#/domain/common/entities/name.builder';
import type { ILoggingService } from '#/logging/logging.interface';
import type { SesEmailQueueService } from '#/modules/email/ses/ses-email-queue.service';
import { createMockSpaceEncryptionService } from '#/modules/spaces/domain/__tests__/space-encryption.service.mock';
import { inviteEmailRecipientBuilder } from '#/modules/spaces/domain/entities/__tests__/invite-email-recipient.builder';
import { spaceBuilder } from '#/modules/spaces/domain/entities/__tests__/space.entity.db.builder';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { SpaceInviteEmailService } from '#/modules/spaces/routes/members/space-invite-email.service';
import { InviteEmailLimitExceededError } from '#/modules/users/domain/members/errors/invite-email-limit-exceeded.error';

const BASE_URI = 'https://app.safe.global';
const INVITE_URL = 'https://app.safe.global/welcome/spaces';

const loggingServiceMock = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
} as MockedObject<ILoggingService>;

const spacesRepositoryMock = {
  findOneOrFail: vi.fn(),
} as MockedObject<ISpacesRepository>;

const sesEmailQueueServiceMock = {
  enqueue: vi.fn(),
} as MockedObject<SesEmailQueueService>;

describe('SpaceInviteEmailService', () => {
  let service: SpaceInviteEmailService;
  let workspaceName: string;
  let maxEmailsPerWorkspace: number;
  let maxEmailsPerInvitee: number;
  let cooldownSeconds: number;
  let emailWindowSeconds: number;
  let fakeConfigurationService: FakeConfigurationService;
  let fakeCacheService: FakeCacheService;
  let spaceEncryptionServiceMock: ReturnType<
    typeof createMockSpaceEncryptionService
  >;

  const setCount = (cacheDir: CacheDir, count: number): Promise<void> =>
    fakeCacheService.hSet(cacheDir, count.toString(), emailWindowSeconds);

  const getCount = async (cacheDir: CacheDir): Promise<number | null> => {
    const count = await fakeCacheService.hGet(cacheDir);
    return count === null ? null : Number(count);
  };

  const buildService = (
    queue?: SesEmailQueueService,
  ): SpaceInviteEmailService =>
    new SpaceInviteEmailService(
      fakeConfigurationService,
      spacesRepositoryMock,
      loggingServiceMock,
      spaceEncryptionServiceMock,
      fakeCacheService,
      queue,
    );

  beforeEach(() => {
    vi.resetAllMocks();
    // Recreated after the reset so the passthrough implementation survives.
    spaceEncryptionServiceMock = createMockSpaceEncryptionService();
    maxEmailsPerWorkspace = faker.number.int({ min: 5, max: 10 });
    maxEmailsPerInvitee = faker.number.int({ min: 2, max: 4 });
    cooldownSeconds = faker.number.int({ min: 30, max: 120 });
    emailWindowSeconds = faker.number.int({ min: 3_600, max: 86_400 });
    fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('safeWebApp.baseUri', BASE_URI);
    fakeConfigurationService.set(
      'spaces.invite.emails.maxPerWorkspace',
      maxEmailsPerWorkspace,
    );
    fakeConfigurationService.set(
      'spaces.invite.emails.cooldownSeconds',
      cooldownSeconds,
    );
    fakeConfigurationService.set(
      'spaces.invite.emails.maxPerInvitee',
      maxEmailsPerInvitee,
    );
    fakeConfigurationService.set(
      'spaces.invite.emails.windowSeconds',
      emailWindowSeconds,
    );
    fakeCacheService = new FakeCacheService();
    workspaceName = nameBuilder();
    spacesRepositoryMock.findOneOrFail.mockResolvedValue(
      spaceBuilder().with('name', workspaceName).build(),
    );
    sesEmailQueueServiceMock.enqueue.mockResolvedValue(undefined);
    service = buildService(sesEmailQueueServiceMock);
  });

  describe('enqueueInviteEmails', () => {
    it('should enqueue an email job for a recipient using the configured invite URL', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledExactlyOnceWith({
        to: recipient.email,
        subject: 'You have been invited to a Safe workspace',
        htmlBody: expect.stringContaining(INVITE_URL),
        textBody: expect.stringContaining(INVITE_URL),
        metadata: {
          spaceId,
        },
      });
    });

    it('should decrypt a ciphertext workspace name before rendering the email (egress)', async () => {
      const spaceId = faker.number.int({ min: 1 });
      spacesRepositoryMock.findOneOrFail.mockResolvedValue(
        spaceBuilder().with('name', 'kms:v1:workspace-name').build(),
      );
      spaceEncryptionServiceMock.decryptSpaceName.mockResolvedValue(
        'Decrypted workspace',
      );

      await service.enqueueInviteEmails({
        recipients: [inviteEmailRecipientBuilder().build()],
        spaceId,
      });

      expect(
        spaceEncryptionServiceMock.decryptSpaceName,
      ).toHaveBeenCalledExactlyOnceWith(spaceId, 'kms:v1:workspace-name');
      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          htmlBody: expect.stringContaining('Decrypted workspace'),
        }),
      );
      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalledWith(
        expect.objectContaining({
          htmlBody: expect.stringContaining('kms:v1:'),
        }),
      );
    });

    it('should not email an invitee again within the cooldown', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      const incrementSpy = vi.spyOn(fakeCacheService, 'hIncrementIfBelow');

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });
      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledOnce();
      expect(incrementSpy).toHaveBeenCalledWith(
        CacheRouter.getSpaceInviteEmailCooldownCacheDir({
          spaceId,
          userId: recipient.userId,
        }),
        1,
        cooldownSeconds,
      );
      expect(loggingServiceMock.info).toHaveBeenCalledWith(
        `Skipped 1 invite email(s) to space ${spaceId}: sent recently or over an email limit`,
      );
    });

    it('should email the same invitee for another workspace within the cooldown', async () => {
      const recipient = inviteEmailRecipientBuilder().build();

      await service.enqueueInviteEmails({
        recipients: [recipient],
        spaceId: faker.number.int({ min: 1, max: 1_000 }),
      });
      await service.enqueueInviteEmails({
        recipients: [recipient],
        spaceId: faker.number.int({ min: 1_001 }),
      });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledTimes(2);
    });

    it('should stop emailing once the workspace reached its limit in the window', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipients = Array.from({ length: maxEmailsPerWorkspace + 1 }, () =>
        inviteEmailRecipientBuilder().build(),
      );
      const incrementSpy = vi.spyOn(fakeCacheService, 'hIncrementIfBelow');

      await service.enqueueInviteEmails({ recipients, spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledTimes(
        maxEmailsPerWorkspace,
      );
      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalledWith(
        expect.objectContaining({
          to: recipients[maxEmailsPerWorkspace].email,
        }),
      );
      expect(incrementSpy).toHaveBeenCalledWith(
        CacheRouter.getSpaceInviteEmailsCacheDir(spaceId),
        maxEmailsPerWorkspace,
        emailWindowSeconds,
      );
    });

    it('should stop emailing an invitee once they reached their limit for the workspace', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      const inviteeKey = CacheRouter.getSpaceInviteeInviteEmailsCacheDir({
        spaceId,
        userId: recipient.userId,
      });
      await setCount(inviteeKey, maxEmailsPerInvitee - 1);
      const incrementSpy = vi.spyOn(fakeCacheService, 'hIncrementIfBelow');

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });
      await fakeCacheService.deleteByKey(
        CacheRouter.getSpaceInviteEmailCooldownCacheDir({
          spaceId,
          userId: recipient.userId,
        }).key,
      );
      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledOnce();
      expect(incrementSpy).toHaveBeenCalledWith(
        inviteeKey,
        maxEmailsPerInvitee,
        emailWindowSeconds,
      );
    });

    it('should email an invitee at their limit in one workspace from another workspace', async () => {
      const recipient = inviteEmailRecipientBuilder().build();
      const spaceAtLimit = faker.number.int({ min: 1, max: 1_000 });
      await setCount(
        CacheRouter.getSpaceInviteeInviteEmailsCacheDir({
          spaceId: spaceAtLimit,
          userId: recipient.userId,
        }),
        maxEmailsPerInvitee,
      );

      await service.enqueueInviteEmails({
        recipients: [recipient],
        spaceId: spaceAtLimit,
      });
      await service.enqueueInviteEmails({
        recipients: [recipient],
        spaceId: faker.number.int({ min: 1_001 }),
      });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledOnce();
    });

    it('should not count an email skipped for the invitee limit against the workspace', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      await setCount(
        CacheRouter.getSpaceInviteeInviteEmailsCacheDir({
          spaceId,
          userId: recipient.userId,
        }),
        maxEmailsPerInvitee,
      );

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailsCacheDir(spaceId)),
      ).resolves.toBeNull();
    });

    it('should not charge the cooldown or the invitee limit for a recipient over the workspace limit', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      const workspaceKey = CacheRouter.getSpaceInviteEmailsCacheDir(spaceId);
      await setCount(workspaceKey, maxEmailsPerWorkspace);

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      await expect(getCount(workspaceKey)).resolves.toBe(maxEmailsPerWorkspace);
      await expect(
        getCount(
          CacheRouter.getSpaceInviteeInviteEmailsCacheDir({
            spaceId,
            userId: recipient.userId,
          }),
        ),
      ).resolves.toBe(0);

      await setCount(workspaceKey, maxEmailsPerWorkspace - 1);
      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ to: recipient.email }),
      );
    });

    it('should not charge the cooldown for a recipient over the invitee limit', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      await setCount(
        CacheRouter.getSpaceInviteeInviteEmailsCacheDir({
          spaceId,
          userId: recipient.userId,
        }),
        maxEmailsPerInvitee,
      );

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      await expect(
        getCount(
          CacheRouter.getSpaceInviteEmailCooldownCacheDir({
            spaceId,
            userId: recipient.userId,
          }),
        ),
      ).resolves.toBe(0);
    });

    it('should swallow and log errors raised while resolving the space', async () => {
      const spaceId = faker.number.int({ min: 1 });
      spacesRepositoryMock.findOneOrFail.mockRejectedValueOnce(
        new Error('Space not found'),
      );

      await expect(
        service.enqueueInviteEmails({
          recipients: [inviteEmailRecipientBuilder().build()],
          spaceId,
        }),
      ).resolves.toBeUndefined();

      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      expect(loggingServiceMock.warn).toHaveBeenCalledWith(
        'Error while enqueueing space invite email: Space not found',
      );
    });

    it('should be a no-op without recipients', async () => {
      await service.enqueueInviteEmails({
        recipients: [],
        spaceId: faker.number.int({ min: 1 }),
      });

      expect(spacesRepositoryMock.findOneOrFail).not.toHaveBeenCalled();
      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
    });

    it('should be a no-op when the SES email queue is not available', async () => {
      const noQueueService = buildService(undefined);
      const spaceId = faker.number.int({ min: 1 });

      await expect(
        noQueueService.enqueueInviteEmails({
          recipients: [inviteEmailRecipientBuilder().build()],
          spaceId,
        }),
      ).resolves.toBeUndefined();

      expect(spacesRepositoryMock.findOneOrFail).not.toHaveBeenCalled();
      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailsCacheDir(spaceId)),
      ).resolves.toBeNull();
    });

    it('should give back every slot of a recipient whose email fails to enqueue', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const [failed, sent] = faker.helpers.multiple(
        () => inviteEmailRecipientBuilder().build(),
        { count: 2 },
      );
      sesEmailQueueServiceMock.enqueue.mockImplementation((job) =>
        job.to === failed.email
          ? Promise.reject(new Error('Redis connection refused'))
          : Promise.resolve(undefined),
      );

      await expect(
        service.enqueueInviteEmails({ recipients: [failed, sent], spaceId }),
      ).resolves.toBeUndefined();

      expect(loggingServiceMock.warn).toHaveBeenCalledExactlyOnceWith(
        'Error while enqueueing space invite email: Redis connection refused',
      );
      const ids = { spaceId, userId: failed.userId };
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailCooldownCacheDir(ids)),
      ).resolves.toBe(0);
      await expect(
        getCount(CacheRouter.getSpaceInviteeInviteEmailsCacheDir(ids)),
      ).resolves.toBe(0);
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailsCacheDir(spaceId)),
      ).resolves.toBe(1);
    });

    it('should email a recipient again within the cooldown after a failed enqueue', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      sesEmailQueueServiceMock.enqueue.mockRejectedValueOnce(
        new Error('Redis connection refused'),
      );

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });
      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).toHaveBeenCalledTimes(2);
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailsCacheDir(spaceId)),
      ).resolves.toBe(1);
    });

    it('should give back the slots already taken when a counter fails', async () => {
      const spaceId = faker.number.int({ min: 1 });
      const recipient = inviteEmailRecipientBuilder().build();
      const ids = { spaceId, userId: recipient.userId };
      const inviteeSlot = CacheRouter.getSpaceInviteeInviteEmailsCacheDir(ids);
      const hIncrementIfBelow =
        fakeCacheService.hIncrementIfBelow.bind(fakeCacheService);
      vi.spyOn(fakeCacheService, 'hIncrementIfBelow').mockImplementation(
        (cacheDir, ...rest) =>
          cacheDir.key === inviteeSlot.key
            ? Promise.reject(new Error('Redis connection refused'))
            : hIncrementIfBelow(cacheDir, ...rest),
      );

      await service.enqueueInviteEmails({ recipients: [recipient], spaceId });

      expect(sesEmailQueueServiceMock.enqueue).not.toHaveBeenCalled();
      expect(loggingServiceMock.warn).toHaveBeenCalledExactlyOnceWith(
        'Error while enqueueing space invite email: Redis connection refused',
      );
      await expect(
        getCount(CacheRouter.getSpaceInviteEmailCooldownCacheDir(ids)),
      ).resolves.toBe(0);
    });

    it('should log a slot it fails to give back', async () => {
      const spaceId = faker.number.int({ min: 1 });
      sesEmailQueueServiceMock.enqueue.mockRejectedValueOnce(
        new Error('Redis connection refused'),
      );
      vi.spyOn(fakeCacheService, 'hDecrementIfPositive').mockRejectedValue(
        new Error('Redis offline'),
      );

      await service.enqueueInviteEmails({
        recipients: [inviteEmailRecipientBuilder().build()],
        spaceId,
      });

      expect(loggingServiceMock.error).toHaveBeenCalledTimes(3);
      expect(loggingServiceMock.error).toHaveBeenCalledWith(
        'Error while releasing a space invite email slot: Redis offline',
      );
    });
  });

  describe('assertWithinWorkspaceEmailLimit', () => {
    const limitError = new InviteEmailLimitExceededError();

    it('should allow emails up to the workspace limit', async () => {
      const spaceId = faker.number.int({ min: 1 });
      await setCount(
        CacheRouter.getSpaceInviteEmailsCacheDir(spaceId),
        maxEmailsPerWorkspace - 2,
      );

      await expect(
        service.assertWithinWorkspaceEmailLimit({ spaceId, emailCount: 2 }),
      ).resolves.toBeUndefined();
    });

    it('should reject emails that would take the workspace over its limit', async () => {
      const spaceId = faker.number.int({ min: 1 });
      await setCount(
        CacheRouter.getSpaceInviteEmailsCacheDir(spaceId),
        maxEmailsPerWorkspace - 1,
      );

      await expect(
        service.assertWithinWorkspaceEmailLimit({ spaceId, emailCount: 2 }),
      ).rejects.toThrow(limitError);
    });

    it('should reject a batch larger than the limit of a workspace that sent none', async () => {
      await expect(
        service.assertWithinWorkspaceEmailLimit({
          spaceId: faker.number.int({ min: 1 }),
          emailCount: maxEmailsPerWorkspace + 1,
        }),
      ).rejects.toThrow(limitError);
    });

    it('should allow invitations without emails once the workspace reached its limit', async () => {
      const spaceId = faker.number.int({ min: 1 });
      await setCount(
        CacheRouter.getSpaceInviteEmailsCacheDir(spaceId),
        maxEmailsPerWorkspace,
      );

      await expect(
        service.assertWithinWorkspaceEmailLimit({ spaceId, emailCount: 0 }),
      ).resolves.toBeUndefined();
    });
  });
});
