// SPDX-License-Identifier: FSL-1.1-MIT
import {
  BadGatewayException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import type { PaymentLink } from '#/datasources/billing-api/entities/payment-link.entity';
import type { Plan } from '#/datasources/billing-api/entities/plan.entity';
import type {
  Subscription,
  SubscriptionStatusFilter,
} from '#/datasources/billing-api/entities/subscription.entity';
import type {
  SubscriptionUpdatePreview,
  UpdateSubscriptionResult,
} from '#/datasources/billing-api/entities/subscription-update.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { LoggingService } from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import {
  getRedirectConfig,
  type RedirectConfig,
  resolveAndValidateRedirectUrl,
} from '#/modules/auth/utils/auth-redirect.helper';
import { IBillingRepository } from '#/modules/billing/domain/billing.repository.interface';
import type { SafeRef } from '#/modules/billing/domain/entities/safe-ref.entity';
import type { WebhookEvent } from '#/modules/billing/domain/entities/webhook-event.entity';
import type { SpaceOfferEligibility } from '#/modules/billing/domain/payment-link-offer.rules';
import {
  isGracePeriodClaimOpen,
  isOfferedToSpace,
  isUnclassifiedTrialLink,
  offersPlan,
} from '#/modules/billing/domain/payment-link-offer.rules';
import {
  SAFES_REMOVED_PLAN_UNCHANGED_MESSAGE,
  UPDATABLE_SUBSCRIPTION_STATUSES,
} from '#/modules/billing/domain/subscription.constants';
import type { CheckoutSession } from '#/modules/billing/routes/entities/checkout-session.entity';
import { toCheckoutSessionDto } from '#/modules/billing/routes/entities/checkout-session.entity';
import type { CheckoutSessionResult } from '#/modules/billing/routes/entities/checkout-session-result.entity';
import {
  GRACE_PERIOD_METADATA_KEY,
  isActiveSubscriptionStatus,
} from '#/modules/entitlements/domain/entitlements.constants';
import {
  isEnforcementActive,
  predatesEnforcement,
} from '#/modules/entitlements/domain/entitlements.rules';
import { parseSafeSeatQuota } from '#/modules/entitlements/domain/feature-package.mapper';
import { ISubscriptionSyncService } from '#/modules/entitlements/domain/subscription-sync.service.interface';
import { ISubscriptionsRepository } from '#/modules/entitlements/domain/subscriptions.repository.interface';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import type { ISpaceSetupBilling } from '#/modules/spaces/domain/setup/space-setup-billing.interface';
import { countSeatsWith } from '#/modules/spaces/domain/setup/space-setup-plan.rules';
import { ISpaceSetupsRepository } from '#/modules/spaces/domain/setup/space-setups.repository.interface';
import {
  assertAdmin,
  assertMember,
} from '#/modules/spaces/domain/space-assert.utils';
import { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';

/** What a signed-out visitor sees when the billing service fails. */
export const TRIAL_PLANS_UNAVAILABLE_MESSAGE =
  'Trial plans are unavailable right now. Please try again later.';

@Injectable()
export class BillingService implements ISpaceSetupBilling {
  private readonly redirectConfig: RedirectConfig;
  private readonly enforcementStartsAt: Date;
  private readonly gracePeriodClaimEndsAt: Date;

  public constructor(
    @Inject(IBillingRepository)
    private readonly billingRepository: IBillingRepository,
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(ISubscriptionSyncService)
    private readonly subscriptionSyncService: ISubscriptionSyncService,
    @Inject(ISubscriptionsRepository)
    private readonly subscriptionsRepository: ISubscriptionsRepository,
    @Inject(ISpacesRepository)
    private readonly spacesRepository: ISpacesRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(ISpaceSetupsRepository)
    private readonly spaceSetupsRepository: ISpaceSetupsRepository,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.redirectConfig = getRedirectConfig(this.configurationService);
    this.enforcementStartsAt = this.configurationService.getOrThrow<Date>(
      'entitlements.enforcementStartsAt',
    );
    this.gracePeriodClaimEndsAt = this.configurationService.getOrThrow<Date>(
      'entitlements.gracePeriodClaimEndsAt',
    );
  }

  public async processWebhook(payload: WebhookEvent): Promise<void> {
    await this.subscriptionSyncService.handleWebhook(payload);
  }

  public async getSubscriptions(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    authPayload: AuthPayload;
    status?: SubscriptionStatusFilter;
  }): Promise<Array<Subscription>> {
    await this.assertSpaceMember(args.spaceId, args.authPayload);

    return await this.billingRepository.getSubscriptionsByCustomerId({
      upstreamCustomerId: args.spaceUuid,
      status: args.status,
    });
  }

  public async getPlan(planId: string): Promise<Plan> {
    return await this.billingRepository.getPlan({ planId });
  }

  public async getSessionUrl(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    authPayload: AuthPayload;
    returnUrl: string;
  }): Promise<{ url: string }> {
    await this.assertSpaceAdmin(args.spaceId, args.authPayload);

    const url = await this.billingRepository.getCustomerSessionUrl({
      upstreamCustomerId: args.spaceUuid,
      returnUrl: this.validateReturnUrl(args.returnUrl),
    });

    return { url };
  }

  public async getSpacePaymentLinks(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    authPayload: AuthPayload;
  }): Promise<Array<PaymentLink>> {
    await this.assertSpaceMember(args.spaceId, args.authPayload);

    return await this.listOfferedPaymentLinks(args);
  }

  /**
   * The general trial plans a Workspace created now is offered: the same
   * filter as for an existing Workspace that has never subscribed, so the
   * links offered before and after it exists are the same ones. No negotiated
   * link: those are made for one Workspace's id.
   */
  /**
   * Public, so any billing failure answers 503 with a fixed message: the
   * upstream text is logged, never relayed.
   */
  public async listTrialPlans(): Promise<Array<PaymentLink>> {
    const generalLinks = await this.billingRepository
      .listPaymentLinks()
      .catch((error: unknown) => {
        this.loggingService.warn({
          message: 'Failed to list the trial plans',
          code: error instanceof DataSourceError ? error.code : undefined,
          error: asError(error).message,
        });
        throw new ServiceUnavailableException(TRIAL_PLANS_UNAVAILABLE_MESSAGE);
      });
    const createdNow = new Date();
    const eligibility: SpaceOfferEligibility = {
      isOfferedGracePeriod: this.isOfferedGracePeriod(createdNow),
      hasEverSubscribed: false,
      activePlanId: null,
    };
    return generalLinks.filter((link) => isOfferedToSpace(link, eligibility));
  }

  public async createCheckoutSession(args: {
    paymentLinkId: string;
    spaceUuid: Space['uuid'];
    returnUrl: string;
  }): Promise<CheckoutSessionResult> {
    return await this.billingRepository.createCheckoutSession({
      paymentLinkId: args.paymentLinkId,
      upstreamCustomerId: args.spaceUuid,
      returnUrl: args.returnUrl,
    });
  }

  public isAvailable(): boolean {
    return true;
  }

  public isEnforced(): boolean {
    return isEnforcementActive({
      now: new Date(),
      startsAt: this.enforcementStartsAt,
    });
  }

  /**
   * Reads the subscription past the cache, so a poll after checkout sees the
   * trial as soon as the billing service has it, and stores it when live.
   */
  public async syncSubscription(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
  }): Promise<boolean> {
    await this.billingRepository.clearSubscriptions({
      upstreamCustomerId: args.spaceUuid,
    });
    const subscriptions =
      await this.billingRepository.getSubscriptionsByCustomerId({
        upstreamCustomerId: args.spaceUuid,
        status: 'all',
      });
    const isLive = subscriptions.some((subscription) =>
      isActiveSubscriptionStatus(subscription.status),
    );
    if (isLive) {
      await this.subscriptionSyncService.syncSpace({
        spaceId: args.spaceId,
        upstreamCustomerId: args.spaceUuid,
      });
    }
    return isLive;
  }

  /**
   * Starts a checkout for a workspace payment link.
   *
   * Admin-only, and gated by `ElevationGuard`.
   */
  public async createCheckoutUrl(args: {
    paymentLinkId: string;
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    authPayload: AuthPayload;
    returnUrl: string;
  }): Promise<CheckoutSessionResult> {
    await this.assertSpaceAdmin(args.spaceId, args.authPayload);
    const returnUrl = this.validateReturnUrl(args.returnUrl);

    // A link the workspace is not offered is not checkable out either, or the
    // filtered list would only be a hint.
    const offeredLinks = await this.listOfferedPaymentLinks(args);
    const paymentLink = offeredLinks.find(
      (link) => link.id === args.paymentLinkId,
    );
    if (!paymentLink) {
      throw new ForbiddenException(
        'This subscription is not available for this workspace',
      );
    }
    await this.assertSafeSeatCapacity({
      spaceId: args.spaceId,
      paymentLink,
    });

    return await this.billingRepository.createCheckoutSession({
      paymentLinkId: args.paymentLinkId,
      upstreamCustomerId: args.spaceUuid,
      returnUrl,
    });
  }

  public async getCheckoutSession(sessionId: string): Promise<CheckoutSession> {
    const session = await this.billingRepository.getCheckoutSession({
      sessionId,
    });

    return toCheckoutSessionDto(session);
  }

  /**
   * What moving this subscription onto `planId` would cost right now.
   *
   * Rejects for the same reasons as the PATCH, bar one: it does not require an
   * updatable subscription. The upstream quotes a canceled one just the same,
   * and refusing would hide the number a client needs to explain why the
   * change is unavailable.
   */
  public async previewSubscriptionUpdate(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    subscriptionId: string;
    planId: string;
    authPayload: AuthPayload;
  }): Promise<SubscriptionUpdatePreview> {
    await this.assertSpaceAdmin(args.spaceId, args.authPayload);
    // No link is resolved: the upstream preview takes only the price, so a tie
    // between several links offering it cannot matter here.
    const [offeredLinks, subscription] = await Promise.all([
      this.listOfferedPaymentLinks(args),
      this.findOwnedSubscription(args),
    ]);
    if (!subscription) {
      throw new NotFoundException('Subscription not found');
    }
    // Before the offer check, as in the PATCH: the offer filter drops the link
    // for the plan in force, so it would answer "not available" instead.
    if (subscription.plan.id === args.planId) {
      throw new ConflictException('The workspace is already on this plan');
    }
    if (!offeredLinks.some((link) => offersPlan(link, args.planId))) {
      throw new ForbiddenException(
        'This plan is not available for this workspace',
      );
    }

    return await this.billingRepository.previewSubscriptionUpdate({
      upstreamCustomerId: args.spaceUuid,
      subscriptionId: args.subscriptionId,
      planId: args.planId,
    });
  }

  /**
   * Moves the workspace onto another plan, removing `removedSafes` first so
   * it fits the new one.
   *
   * Admin-only, and gated by `ElevationGuard`.
   *
   * Returning does not mean the entitlements have moved: those are
   * materialized when the upstream's webhook arrives, so
   * `GET /v1/spaces/:spaceId/entitlements` answers with the previous plan
   * until then. Same as after a checkout.
   */
  public async updateSubscription(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
    subscriptionId: string;
    planId: string;
    paymentLinkId?: string;
    removedSafes?: Array<SafeRef>;
    authPayload: AuthPayload;
  }): Promise<UpdateSubscriptionResult> {
    await this.assertSpaceAdmin(args.spaceId, args.authPayload);

    const [offeredLinks, subscription] = await Promise.all([
      this.listOfferedPaymentLinks(args),
      this.findOwnedSubscription(args),
    ]);

    // The subscription's own state is settled before the offer is: the link
    // for the plan in force is filtered out of the offered set, so resolving
    // it first would answer 403 for a plan the workspace already has.
    if (!subscription) {
      throw new NotFoundException('Subscription not found');
    }

    this.assertPlanChangeable(subscription, args.planId);

    const paymentLink = this.paymentLinkForPlanOrFail(offeredLinks, args);

    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    await this.removeSafes({ ...args, actorUserId: userId });

    await this.assertSafeSeatCapacity({
      spaceId: args.spaceId,
      paymentLink,
    });

    return await this.changePlanUpstream({
      ...args,
      paymentLinkId: paymentLink.id,
    }).catch((error: unknown) =>
      this.rethrowPlanChangeFailure({ ...args, error }),
    );
  }

  private assertPlanChangeable(
    subscription: Subscription,
    planId: string,
  ): void {
    // Upstream rejects this too, but as a 400 after a round trip.
    if (!UPDATABLE_SUBSCRIPTION_STATUSES.includes(subscription.status)) {
      throw new ConflictException(
        'This subscription is not in an updatable state',
      );
    }

    if (subscription.plan.id === planId) {
      throw new ConflictException('The workspace is already on this plan');
    }
  }

  private async changePlanUpstream(args: {
    spaceUuid: Space['uuid'];
    subscriptionId: string;
    planId: string;
    paymentLinkId: string;
  }): Promise<UpdateSubscriptionResult> {
    const result = await this.billingRepository.updateSubscription({
      upstreamCustomerId: args.spaceUuid,
      subscriptionId: args.subscriptionId,
      planId: args.planId,
      paymentLinkId: args.paymentLinkId,
    });

    // Relaying a 200 would say the workspace moved plan when it did not, and
    // the client would re-read the old plan with nothing explaining why.
    if (!result.success) {
      this.loggingService.error(
        `Billing service reported an unsuccessful plan change for subscription ${args.subscriptionId} of workspace ${args.spaceUuid}`,
      );
      throw new BadGatewayException('Plan change failed upstream');
    }

    return result;
  }

  private async removeSafes(args: {
    spaceId: Space['id'];
    actorUserId: number;
    removedSafes?: Array<SafeRef>;
  }): Promise<void> {
    if (!args.removedSafes || args.removedSafes.length === 0) {
      return;
    }
    try {
      await this.spaceSafesRepository.delete({
        spaceId: args.spaceId,
        actorUserId: args.actorUserId,
        payload: args.removedSafes,
      });
    } catch (error) {
      if (!(error instanceof NotFoundException)) {
        throw error;
      }
      this.loggingService.debug(
        `None of the ${args.removedSafes.length} Safe(s) to remove are left in workspace ${args.spaceId}`,
      );
    }
  }

  /**
   * A plan change that carried `removedSafes` failed with those Safes already
   * out of the workspace, so the caller is told to retry.
   */
  private rethrowPlanChangeFailure(args: {
    error: unknown;
    removedSafes?: Array<SafeRef>;
    spaceUuid: Space['uuid'];
    subscriptionId: string;
    planId: string;
  }): never {
    if (!args.removedSafes || args.removedSafes.length === 0) {
      throw args.error;
    }
    this.loggingService.error(
      `Plan change to ${args.planId} failed for subscription ${args.subscriptionId} of workspace ${args.spaceUuid} after removing ${args.removedSafes.length} Safe(s): ${asError(args.error).message}`,
    );
    throw new BadGatewayException(SAFES_REMOVED_PLAN_UNCHANGED_MESSAGE);
  }

  /**
   * The general catalog narrowed to what this workspace is entitled to, with
   * the space-specific catalog merged in on top, always offered: a link
   * negotiated for one customer is not subject to the general enforcement
   * rule. Space-specific wins on a shared id. Authorizes nothing: callers
   * assert membership first, as {@link getSpacePaymentLinks} does.
   */
  public async listOfferedPaymentLinks(args: {
    spaceId: Space['id'];
    spaceUuid: Space['uuid'];
  }): Promise<Array<PaymentLink>> {
    const [spaceLinks, generalLinks, eligibility] = await Promise.all([
      this.billingRepository.listPaymentLinks({
        upstreamCustomerId: args.spaceUuid,
      }),
      this.billingRepository.listPaymentLinks(),
      this.getOfferEligibility(args.spaceId),
    ]);

    const unclassified = generalLinks.filter(isUnclassifiedTrialLink);
    if (unclassified.length > 0) {
      this.loggingService.error(
        `Trial payment link(s) offered to nobody, missing a recognized ${GRACE_PERIOD_METADATA_KEY} tag: ${unclassified
          .map((link) => link.id)
          .join(', ')}`,
      );
    }

    const offeredGeneralLinks = generalLinks.filter((link) =>
      isOfferedToSpace(link, eligibility),
    );

    return [
      ...new Map(
        [...offeredGeneralLinks, ...spaceLinks].map((link) => [link.id, link]),
      ).values(),
    ];
  }

  private async getOfferEligibility(
    spaceId: Space['id'],
  ): Promise<SpaceOfferEligibility> {
    const [spaceCreatedAt, subscription] = await Promise.all([
      this.spacesRepository.findCreatedAtById(spaceId),
      this.subscriptionsRepository.getSubscriptionSummary(spaceId),
    ]);

    return {
      isOfferedGracePeriod: this.isOfferedGracePeriod(spaceCreatedAt),
      hasEverSubscribed: subscription.hasEverSubscribed,
      activePlanId: subscription.activePlanId,
    };
  }

  /** A Workspace created before enforcement, while the grace is claimable. */
  private isOfferedGracePeriod(spaceCreatedAt: Date): boolean {
    return (
      predatesEnforcement({
        createdAt: spaceCreatedAt,
        startsAt: this.enforcementStartsAt,
      }) &&
      isGracePeriodClaimOpen({
        now: new Date(),
        endsAt: this.gracePeriodClaimEndsAt,
      })
    );
  }

  /**
   * The subscription named by the path, if it is this workspace's — the param
   * alone names one in the upstream's namespace, not necessarily this
   * customer's.
   *
   * Cache-first, so status and plan can lag by the billing TTL. Tolerable: the
   * upstream re-checks both, and the checks built on this exist to answer
   * without a round trip and say which one failed.
   */
  private async findOwnedSubscription(args: {
    spaceUuid: Space['uuid'];
    subscriptionId: string;
  }): Promise<Subscription | undefined> {
    const subscriptions =
      await this.billingRepository.getSubscriptionsByCustomerId({
        upstreamCustomerId: args.spaceUuid,
      });

    return subscriptions.find(
      (candidate) => candidate.id === args.subscriptionId,
    );
  }

  /**
   * Which offered link the upstream must copy the new plan's metadata from.
   *
   * A caller-supplied `paymentLinkId` is checked, not trusted: the upstream
   * does not verify that the link it reads offers the plan it bills, so an
   * unchecked pair would buy one plan and be entitled to another.
   */
  private paymentLinkForPlanOrFail(
    offeredLinks: Array<PaymentLink>,
    args: { planId: string; paymentLinkId?: string },
  ): PaymentLink {
    if (args.paymentLinkId !== undefined) {
      const named = offeredLinks.find((link) => link.id === args.paymentLinkId);
      // Honoured or refused, never swapped for another offering the same plan.
      if (!named) {
        throw new ForbiddenException(
          'This payment link is not available for this workspace',
        );
      }
      if (!offersPlan(named, args.planId)) {
        throw new UnprocessableEntityException(
          'The payment link does not offer this plan',
        );
      }
      return named;
    }

    const linksOfferingPlan = offeredLinks.filter((link) =>
      offersPlan(link, args.planId),
    );
    if (linksOfferingPlan.length === 0) {
      throw new ForbiddenException(
        'This plan is not available for this workspace',
      );
    }
    if (linksOfferingPlan.length > 1) {
      // A negotiated link beside the general one, say: same price, different
      // metadata and so different entitlements. Only the caller can pick.
      this.loggingService.error(
        `Payment link(s) sharing price ${args.planId}, cannot pick one: ${linksOfferingPlan
          .map((link) => link.id)
          .join(', ')}`,
      );
      throw new ConflictException(
        'Several plans match; specify which paymentLinkId to use',
      );
    }

    return linksOfferingPlan[0];
  }

  /**
   * Refuses a plan whose `FEATURE_SAFE_SEATS` is below the workspace's
   * current Safe count, the Safes its pending setup will add included
   */
  private async assertSafeSeatCapacity(args: {
    spaceId: Space['id'];
    paymentLink: PaymentLink;
  }): Promise<void> {
    const quota = parseSafeSeatQuota(args.paymentLink.metadata, (message) =>
      this.loggingService.warn(message),
    );
    // No quota to enforce: skip the count query entirely.
    if (quota === null) {
      return;
    }

    const setup = await this.spaceSetupsRepository.findBySpaceId(args.spaceId);
    const seats = await countSeatsWith(this.spaceSafesRepository, {
      spaceId: args.spaceId,
      safes: setup?.status === 'PENDING' ? setup.payload.safes : [],
    });
    if (seats > quota) {
      throw new ConflictException(
        "This plan doesn't offer enough Safe seats for the workspace's current Safes",
      );
    }
  }

  private validateReturnUrl(returnUrl: string): string {
    return resolveAndValidateRedirectUrl(this.redirectConfig, returnUrl);
  }

  private async assertSpaceMember(
    spaceId: Space['id'],
    authPayload: AuthPayload,
  ): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertMember(this.membersRepository, spaceId, userId);
  }

  private async assertSpaceAdmin(
    spaceId: Space['id'],
    authPayload: AuthPayload,
  ): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertAdmin(this.membersRepository, spaceId, userId);
  }
}
