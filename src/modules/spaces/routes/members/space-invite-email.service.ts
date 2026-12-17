// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, Optional } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { SesEmailQueueService } from '#/modules/email/ses/ses-email-queue.service';
import type { InviteEmailRecipient } from '#/modules/spaces/domain/entities/invite-email-recipient.entity';
import type { InviteEmailSendLimit } from '#/modules/spaces/domain/entities/invite-email-send-limit.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { SpaceEncryptionService } from '#/modules/spaces/domain/space-encryption.service';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import {
  renderSpaceInviteEmailHtml,
  renderSpaceInviteEmailText,
  SPACE_INVITE_EMAIL_SUBJECT,
  SPACE_INVITE_PATH,
} from '#/modules/spaces/routes/members/templates/space-invite-email.template';
import { InviteEmailLimitExceededError } from '#/modules/users/domain/members/errors/invite-email-limit-exceeded.error';

/**
 * Builds and enqueues space invite emails from a Workspace: per invitee at
 * most one per cooldown and `spaces.invite.emails.maxPerInvitee` per window,
 * and in all at most `spaces.invite.emails.maxPerWorkspace` per window.
 */
@Injectable()
export class SpaceInviteEmailService {
  private readonly inviteUrl: string;
  private readonly maxEmailsPerWorkspace: number;
  private readonly maxEmailsPerInvitee: number;
  private readonly cooldownSeconds: number;
  private readonly emailWindowSeconds: number;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(SpaceEncryptionService)
    private readonly spaceEncryptionService: SpaceEncryptionService,
    @Inject(CacheService)
    private readonly cacheService: ICacheService,
    @Optional()
    private readonly sesEmailQueueService?: SesEmailQueueService,
  ) {
    const baseUri =
      this.configurationService.getOrThrow<string>('safeWebApp.baseUri');
    this.inviteUrl = new URL(SPACE_INVITE_PATH, baseUri).toString();
    this.maxEmailsPerWorkspace = this.configurationService.getOrThrow<number>(
      'spaces.invite.emails.maxPerWorkspace',
    );
    this.cooldownSeconds = this.configurationService.getOrThrow<number>(
      'spaces.invite.emails.cooldownSeconds',
    );
    this.maxEmailsPerInvitee = this.configurationService.getOrThrow<number>(
      'spaces.invite.emails.maxPerInvitee',
    );
    this.emailWindowSeconds = this.configurationService.getOrThrow<number>(
      'spaces.invite.emails.windowSeconds',
    );
  }

  /**
   * Rejects, before anything is written, invitations whose emails would take
   * the Workspace over its invitation email limit. Every email invitee counts,
   * even one still in the resend cooldown.
   *
   * @throws {InviteEmailLimitExceededError} when the limit would be exceeded
   */
  public async assertWithinWorkspaceEmailLimit(args: {
    spaceId: Space['id'];
    emailCount: number;
  }): Promise<void> {
    if (args.emailCount === 0) {
      return;
    }
    const sent =
      (await this.cacheService.getCounter(
        CacheRouter.getSpaceInviteEmailsRateLimitCacheKey(args.spaceId),
      )) ?? 0;
    if (sent + args.emailCount > this.maxEmailsPerWorkspace) {
      throw new InviteEmailLimitExceededError();
    }
  }

  /**
   * Enqueues the invite email of each recipient, skipping those emailed
   * within the cooldown or over the invitee or Workspace limit.
   *
   * @param args.recipients - Invitees with an email address.
   * @param args.spaceId - Space the invitations belong to.
   */
  public async enqueueInviteEmails(args: {
    recipients: Array<InviteEmailRecipient>;
    spaceId: Space['id'];
  }): Promise<void> {
    if (!(this.sesEmailQueueService && args.recipients.length)) {
      return;
    }
    const queue = this.sesEmailQueueService;

    try {
      const workspaceName = await this.getWorkspaceName(args.spaceId);
      const recipients = await this.claimSendSlots(args);

      await Promise.all(
        recipients.map((recipient) => {
          const templateArgs = {
            email: recipient.email,
            workspaceName,
            actionUrl: this.inviteUrl,
          };
          return queue.enqueue({
            to: recipient.email,
            subject: SPACE_INVITE_EMAIL_SUBJECT,
            htmlBody: renderSpaceInviteEmailHtml(templateArgs),
            textBody: renderSpaceInviteEmailText(templateArgs),
            metadata: {
              spaceId: args.spaceId,
            },
          });
        }),
      );
    } catch (error) {
      this.loggingService.warn(
        `Error while enqueueing space invite email: ${asError(error).message}`,
      );
    }
  }

  /**
   * The recipients outside the cooldown, while the invitee and Workspace
   * limits allow. A recipient who is not emailed is charged against none of them.
   */
  private async claimSendSlots(args: {
    recipients: Array<InviteEmailRecipient>;
    spaceId: Space['id'];
  }): Promise<Array<InviteEmailRecipient>> {
    const limits = this.getSendLimits(args.spaceId);
    const claimed = await Promise.all(
      args.recipients.map((recipient) => this.claimAll(recipient, limits)),
    );
    const granted = args.recipients.filter((_, index) => claimed[index]);
    const skipped = args.recipients.length - granted.length;
    if (skipped > 0) {
      this.loggingService.info(
        `Skipped ${skipped} invite email(s) to space ${args.spaceId}: sent recently or over an email limit`,
      );
    }
    return granted;
  }

  /** In claim order: the cooldown, then the invitee limit, then the Workspace limit. */
  private getSendLimits(spaceId: Space['id']): Array<InviteEmailSendLimit> {
    return [
      {
        key: ({ userId }) =>
          CacheRouter.getSpaceInviteEmailCooldownCacheKey({ spaceId, userId }),
        ttlSeconds: this.cooldownSeconds,
        max: 1,
      },
      {
        key: ({ userId }) =>
          CacheRouter.getSpaceInviteeInviteEmailsRateLimitCacheKey({
            spaceId,
            userId,
          }),
        ttlSeconds: this.emailWindowSeconds,
        max: this.maxEmailsPerInvitee,
      },
      {
        key: () => CacheRouter.getSpaceInviteEmailsRateLimitCacheKey(spaceId),
        ttlSeconds: this.emailWindowSeconds,
        max: this.maxEmailsPerWorkspace,
      },
    ];
  }

  /** Counts one email on each limit in turn; on the first one exceeded, gives back every count taken. */
  private async claimAll(
    recipient: InviteEmailRecipient,
    limits: Array<InviteEmailSendLimit>,
  ): Promise<boolean> {
    const counted: Array<string> = [];
    for (const limit of limits) {
      const key = limit.key(recipient);
      const count = await this.cacheService.increment(key, limit.ttlSeconds, 0);
      counted.push(key);
      if (count > limit.max) {
        await Promise.all(counted.map((k) => this.cacheService.decrement(k)));
        return false;
      }
    }
    return true;
  }

  private async getWorkspaceName(spaceId: Space['id']): Promise<string> {
    const space = await this.spacesRepository.findOneOrFail({
      where: { id: spaceId },
      select: { name: true },
    });
    return await this.spaceEncryptionService.decryptSpaceName(
      spaceId,
      space.name,
    );
  }
}
