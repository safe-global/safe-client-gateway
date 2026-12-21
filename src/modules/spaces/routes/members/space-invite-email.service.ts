// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, Optional } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { CacheRouter } from '#/datasources/cache/cache.router';
import {
  CacheService,
  type ICacheService,
} from '#/datasources/cache/cache.service.interface';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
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
    const sent = Number(
      (await this.cacheService.hGet(
        CacheRouter.getSpaceInviteEmailsCacheDir(args.spaceId),
      )) ?? 0,
    );
    if (sent + args.emailCount > this.maxEmailsPerWorkspace) {
      throw new InviteEmailLimitExceededError();
    }
  }

  /**
   * Enqueues the invite email of each recipient, skipping those emailed
   * within the cooldown or over the invitee or Workspace limit. A recipient
   * whose email is not enqueued is charged against none of the limits.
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

    let workspaceName: string;
    try {
      workspaceName = await this.getWorkspaceName(args.spaceId);
    } catch (error) {
      this.logEnqueueError(error);
      return;
    }
    const limits = this.getSendLimits(args.spaceId);
    const results = await Promise.allSettled(
      args.recipients.map((recipient) =>
        this.enqueueWithinLimits({
          recipient,
          limits,
          enqueue: () =>
            queue.enqueue(
              this.buildInviteEmail({
                recipient,
                workspaceName,
                spaceId: args.spaceId,
              }),
            ),
        }),
      ),
    );
    this.logOutcome(args.spaceId, results);
  }

  private buildInviteEmail(args: {
    recipient: InviteEmailRecipient;
    workspaceName: string;
    spaceId: Space['id'];
  }): Parameters<SesEmailQueueService['enqueue']>[0] {
    const templateArgs = {
      email: args.recipient.email,
      workspaceName: args.workspaceName,
      actionUrl: this.inviteUrl,
    };
    return {
      to: args.recipient.email,
      subject: SPACE_INVITE_EMAIL_SUBJECT,
      htmlBody: renderSpaceInviteEmailHtml(templateArgs),
      textBody: renderSpaceInviteEmailText(templateArgs),
      metadata: {
        spaceId: args.spaceId,
      },
    };
  }

  /** @returns whether the email was enqueued; when it was not, every slot it took is given back. */
  private async enqueueWithinLimits(args: {
    recipient: InviteEmailRecipient;
    limits: Array<InviteEmailSendLimit>;
    enqueue: () => Promise<unknown>;
  }): Promise<boolean> {
    const slots = await this.claimAll(args.recipient, args.limits);
    if (!slots) {
      return false;
    }
    try {
      await args.enqueue();
    } catch (error) {
      await this.release(slots);
      throw error;
    }
    return true;
  }

  /** In claim order: the cooldown, then the invitee limit, then the Workspace limit. */
  private getSendLimits(spaceId: Space['id']): Array<InviteEmailSendLimit> {
    return [
      {
        slot: ({ userId }) =>
          CacheRouter.getSpaceInviteEmailCooldownCacheDir({ spaceId, userId }),
        ttlSeconds: this.cooldownSeconds,
        max: 1,
      },
      {
        slot: ({ userId }) =>
          CacheRouter.getSpaceInviteeInviteEmailsCacheDir({ spaceId, userId }),
        ttlSeconds: this.emailWindowSeconds,
        max: this.maxEmailsPerInvitee,
      },
      {
        slot: () => CacheRouter.getSpaceInviteEmailsCacheDir(spaceId),
        ttlSeconds: this.emailWindowSeconds,
        max: this.maxEmailsPerWorkspace,
      },
    ];
  }

  /** Takes a slot of every limit or, giving back what it took, none: `null` when a limit is reached. */
  private async claimAll(
    recipient: InviteEmailRecipient,
    limits: Array<InviteEmailSendLimit>,
  ): Promise<Array<CacheDir> | null> {
    const claimed: Array<CacheDir> = [];
    for (const limit of limits) {
      const slot = limit.slot(recipient);
      const { incremented } = await this.cacheService
        .hIncrementIfBelow(slot, limit.max, limit.ttlSeconds)
        .catch(async (error: unknown) => {
          await this.release(claimed);
          throw error;
        });
      if (!incremented) {
        await this.release(claimed);
        return null;
      }
      claimed.push(slot);
    }
    return claimed;
  }

  private async release(slots: Array<CacheDir>): Promise<void> {
    const results = await Promise.allSettled(
      slots.map((slot) => this.cacheService.hDecrementIfPositive(slot)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        this.loggingService.error(
          `Error while releasing a space invite email slot: ${asError(result.reason).message}`,
        );
      }
    }
  }

  private logOutcome(
    spaceId: Space['id'],
    results: Array<PromiseSettledResult<boolean>>,
  ): void {
    const skipped = results.filter(
      (result) => result.status === 'fulfilled' && !result.value,
    ).length;
    if (skipped > 0) {
      this.loggingService.info(
        `Skipped ${skipped} invite email(s) to space ${spaceId}: sent recently or over an email limit`,
      );
    }
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logEnqueueError(result.reason);
      }
    }
  }

  private logEnqueueError(error: unknown): void {
    this.loggingService.warn(
      `Error while enqueueing space invite email: ${asError(error).message}`,
    );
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
