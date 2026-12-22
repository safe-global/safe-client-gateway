// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { SubscriptionStatus } from '#/datasources/billing-api/entities/subscription.entity';
import { featureBuilder } from '#/modules/entitlements/domain/entities/__tests__/feature.builder';
import { spaceSubscriptionBuilder } from '#/modules/entitlements/domain/entities/__tests__/space-subscription.builder';
import { subscriptionEntitlementBuilder } from '#/modules/entitlements/domain/entities/__tests__/subscription-entitlement.builder';
import { PAID_FEATURES_ON_TRIAL_FEATURE_KEY } from '#/modules/entitlements/domain/entities/feature.entity';
import type { SpaceSubscription } from '#/modules/entitlements/domain/entities/space-subscription.entity';
import { DAY_IN_MS } from '#/modules/entitlements/domain/entitlements.constants';
import type { FeatureDefaults } from '#/modules/entitlements/domain/entitlements.rules';
import {
  effectiveEntitlement,
  eventPeriodStart,
  fitsWithinQuota,
  isEnforcementActive,
  predatesEnforcement,
  resetsAt,
} from '#/modules/entitlements/domain/entitlements.rules';

function feature(overrides?: Partial<FeatureDefaults>): FeatureDefaults {
  return { ...featureBuilder().build(), ...overrides };
}

function subscription(
  status: SubscriptionStatus,
  paidFeaturesOnTrial?: { enabled: boolean },
): SpaceSubscription {
  const entitlements = paidFeaturesOnTrial
    ? [
        subscriptionEntitlementBuilder()
          .with('enabled', paidFeaturesOnTrial.enabled)
          .with('quota', null)
          .with(
            'feature',
            featureBuilder()
              .with('key', PAID_FEATURES_ON_TRIAL_FEATURE_KEY)
              .build(),
          )
          .build(),
      ]
    : [];
  return spaceSubscriptionBuilder()
    .with('status', status)
    .with('entitlements', entitlements)
    .build();
}

describe('entitlements rules', () => {
  describe('isEnforcementActive', () => {
    const startsAt = faker.date.recent();

    it.each([
      ['before the date', new Date(startsAt.getTime() - 1), false],
      ['on the date', new Date(startsAt.getTime()), true],
      ['after the date', new Date(startsAt.getTime() + 1), true],
    ])('is %s', (_label, now, expected) => {
      expect(isEnforcementActive({ now, startsAt })).toBe(expected);
    });
  });

  describe('predatesEnforcement', () => {
    const startsAt = faker.date.recent();

    it.each([
      ['created before the date', new Date(startsAt.getTime() - 1), true],
      ['created on the date', new Date(startsAt.getTime()), false],
      ['created after the date', new Date(startsAt.getTime() + 1), false],
    ])('is %s', (_label, createdAt, expected) => {
      expect(predatesEnforcement({ createdAt, startsAt })).toBe(expected);
    });
  });

  describe('fitsWithinQuota', () => {
    it('never blocks on an unlimited quota', () => {
      expect(
        fitsWithinQuota({
          quota: null,
          used: faker.number.int({ min: 1, max: 1_000 }),
          delta: faker.number.int({ min: 1, max: 100 }),
        }),
      ).toBe(true);
    });

    it.each([
      ['room for the batch', 8, 2, true],
      ['exactly filling the quota', 9, 1, true],
      ['the batch overshooting', 8, 3, false],
      ['at the limit and consuming nothing', 10, 0, true],
      ['at the limit and consuming one', 10, 1, false],
      ['over the limit and consuming nothing', 12, 0, false],
      ['over the limit and consuming one', 12, 1, false],
    ])('is %s', (_label, used, delta, expected) => {
      expect(fitsWithinQuota({ quota: 10, used, delta })).toBe(expected);
    });

    it('refuses a spend on a zero quota', () => {
      expect(fitsWithinQuota({ quota: 0, used: 0, delta: 1 })).toBe(false);
    });

    it('admits a zero-cost action on a zero quota', () => {
      expect(fitsWithinQuota({ quota: 0, used: 0, delta: 0 })).toBe(true);
    });
  });

  describe('effectiveEntitlement', () => {
    it('falls back to the catalog defaults with no purchased package', () => {
      expect(
        effectiveEntitlement({
          feature: feature({ freeEnabled: true, freeQuota: 2, freeValue: 'x' }),
          purchased: undefined,
          subscription: null,
        }),
      ).toStrictEqual({ enabled: true, quota: 2, value: 'x' });
    });

    it('lets the purchased package win, including a null (unlimited) quota', () => {
      expect(
        effectiveEntitlement({
          feature: feature({ freeQuota: 2 }),
          purchased: { enabled: true, quota: null, value: null },
          subscription: subscription('active'),
        }),
      ).toStrictEqual({ enabled: true, quota: null, value: null });
    });

    it('enables a purchased feature the catalog disables', () => {
      expect(
        effectiveEntitlement({
          feature: feature({ freeEnabled: false, freeQuota: 0 }),
          purchased: { enabled: true, quota: 20, value: null },
          subscription: subscription('active'),
        }),
      ).toStrictEqual({ enabled: true, quota: 20, value: null });
    });

    it('honours a purchased row that switches the feature off', () => {
      expect(
        effectiveEntitlement({
          feature: feature({ freeEnabled: true }),
          purchased: { enabled: false, quota: null, value: null },
          subscription: subscription('active'),
        }),
      ).toStrictEqual({ enabled: false, quota: null, value: null });
    });

    describe('a plan-included feature', () => {
      const notes = feature({
        key: 'workspace_notes',
        freeEnabled: false,
        freeQuota: null,
        freeValue: null,
      });

      it('is granted by any active subscription with no purchased row', () => {
        expect(
          effectiveEntitlement({
            feature: notes,
            purchased: undefined,
            subscription: subscription('active'),
          }),
        ).toStrictEqual({ enabled: true, quota: null, value: null });
      });

      it('stays off on the Free plan', () => {
        expect(
          effectiveEntitlement({
            feature: notes,
            purchased: undefined,
            subscription: null,
          }),
        ).toStrictEqual({ enabled: false, quota: null, value: null });
      });

      it('honours an explicit purchased false', () => {
        expect(
          effectiveEntitlement({
            feature: notes,
            purchased: { enabled: false, quota: null, value: null },
            subscription: subscription('active'),
          }),
        ).toStrictEqual({ enabled: false, quota: null, value: null });
      });
    });

    it('leaves a feature the plan does not include on its catalog default', () => {
      expect(
        effectiveEntitlement({
          feature: feature({
            key: 'policies',
            freeEnabled: false,
            freeQuota: null,
            freeValue: null,
          }),
          purchased: undefined,
          subscription: subscription('active'),
        }),
      ).toStrictEqual({ enabled: false, quota: null, value: null });
    });

    describe('a paid-plan-only feature', () => {
      const sponsoredTransactions = feature({
        key: 'sponsored_transactions',
        freeEnabled: false,
        freeQuota: 0,
        freeValue: null,
      });
      const purchased = {
        enabled: true,
        quota: faker.number.int({ min: 1, max: 1_000 }),
        value: null,
      };

      it('has nothing left to use on a trial, whatever the package grants', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: subscription('trialing'),
          }),
        ).toStrictEqual({ enabled: true, quota: 0, value: null });
      });

      it('keeps the catalog default on a trial whose package does not grant it', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased: undefined,
            subscription: subscription('trialing'),
          }),
        ).toStrictEqual({ enabled: false, quota: 0, value: null });
      });

      it('grants the package once the plan is paid', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: subscription('active'),
          }),
        ).toStrictEqual(purchased);
      });

      it('keeps the package on a trial flagged to keep paid features', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: subscription('trialing', { enabled: true }),
          }),
        ).toStrictEqual(purchased);
      });

      it('withholds the package on a trial whose flag is switched off', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: subscription('trialing', { enabled: false }),
          }),
        ).toStrictEqual({ enabled: true, quota: 0, value: null });
      });

      it('grants the package once a flagged plan is paid', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: subscription('active', { enabled: true }),
          }),
        ).toStrictEqual(purchased);
      });

      it('keeps the catalog default on a flagged trial whose package does not grant it', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased: undefined,
            subscription: subscription('trialing', { enabled: true }),
          }),
        ).toStrictEqual({ enabled: false, quota: 0, value: null });
      });

      it('withholds the package on a trial whose entitlements are not loaded', () => {
        expect(
          effectiveEntitlement({
            feature: sponsoredTransactions,
            purchased,
            subscription: spaceSubscriptionBuilder()
              .with('status', 'trialing')
              .with('entitlements', undefined)
              .build(),
          }),
        ).toStrictEqual({ enabled: true, quota: 0, value: null });
      });
    });

    it('leaves the other features of a trial to the package', () => {
      const purchased = {
        enabled: true,
        quota: faker.number.int({ min: 1, max: 1_000 }),
        value: null,
      };

      expect(
        effectiveEntitlement({
          feature: feature({ key: 'safe_seats' }),
          purchased,
          subscription: subscription('trialing'),
        }),
      ).toStrictEqual(purchased);
    });
  });

  describe('eventPeriodStart', () => {
    const spaceCreatedAt = new Date('2026-01-01T00:00:00Z');

    it('anchors on the billing cycle when subscribed', () => {
      const currentPeriodStart = new Date('2026-07-01T00:00:00Z');

      expect(
        eventPeriodStart({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: { currentPeriodStart, currentPeriodEnd: null },
          now: new Date('2026-07-15T00:00:00Z'),
        }),
      ).toStrictEqual(currentPeriodStart);
    });

    it('starts the quota period with a monthly plan, even one from Feb 28 to Mar 31', () => {
      const currentPeriodStart = new Date('2026-02-28T00:00:00Z');

      expect(
        eventPeriodStart({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: {
            currentPeriodStart,
            currentPeriodEnd: new Date('2026-03-31T00:00:00Z'),
          },
          now: new Date('2026-03-30T00:00:00Z'),
        }),
      ).toStrictEqual(currentPeriodStart);
    });

    it.each([
      ['the first month', '2026-01-20T00:00:00Z', '2026-01-15T10:30:00Z'],
      ['a later month', '2026-03-20T00:00:00Z', '2026-03-15T10:30:00Z'],
      [
        'exactly when a new month starts',
        '2026-02-15T10:30:00Z',
        '2026-02-15T10:30:00Z',
      ],
      [
        'one millisecond before a new month starts',
        '2026-02-15T10:29:59.999Z',
        '2026-01-15T10:30:00Z',
      ],
      ['the last month', '2026-12-20T00:00:00Z', '2026-12-15T10:30:00Z'],
      [
        'after the plan ended, before the renewal arrives',
        '2027-02-20T00:00:00Z',
        '2026-12-15T10:30:00Z',
      ],
    ])(
      'starts a new quota period every month on a yearly plan: %s',
      (_label, now, expected) => {
        expect(
          eventPeriodStart({
            feature: feature({ freePeriod: 30 }),
            spaceCreatedAt,
            cycle: {
              currentPeriodStart: new Date('2026-01-15T10:30:00Z'),
              currentPeriodEnd: new Date('2027-01-15T10:30:00Z'),
            },
            now: new Date(now),
          }),
        ).toStrictEqual(new Date(expected));
      },
    );

    it.each([
      [
        'still in January',
        '2027-01-31T00:00:00Z',
        '2027-02-15T00:00:00Z',
        '2027-01-31T00:00:00Z',
      ],
      [
        'in February',
        '2027-01-31T00:00:00Z',
        '2027-03-01T00:00:00Z',
        '2027-02-28T00:00:00Z',
      ],
      [
        'in February of a leap year',
        '2028-01-31T00:00:00Z',
        '2028-03-01T00:00:00Z',
        '2028-02-29T00:00:00Z',
      ],
      [
        'in March',
        '2027-01-31T00:00:00Z',
        '2027-04-01T00:00:00Z',
        '2027-03-31T00:00:00Z',
      ],
    ])(
      'starts the quota period on the last day of a shorter month when the plan starts on the 31st: %s',
      (_label, start, now, expected) => {
        const currentPeriodStart = new Date(start);
        const currentPeriodEnd = new Date(currentPeriodStart);
        currentPeriodEnd.setUTCFullYear(currentPeriodEnd.getUTCFullYear() + 1);

        expect(
          eventPeriodStart({
            feature: feature({ freePeriod: 30 }),
            spaceCreatedAt,
            cycle: { currentPeriodStart, currentPeriodEnd },
            now: new Date(now),
          }),
        ).toStrictEqual(new Date(expected));
      },
    );

    it.each([
      ['the first month', '2026-10-15T00:00:00Z', '2026-10-01T09:00:00Z'],
      ['the second month', '2026-11-15T00:00:00Z', '2026-11-01T09:00:00Z'],
    ])(
      'starts a new quota period every month on a 60-day trial: %s',
      (_label, now, expected) => {
        expect(
          eventPeriodStart({
            feature: feature({ freePeriod: 30 }),
            spaceCreatedAt,
            cycle: {
              currentPeriodStart: new Date('2026-10-01T09:00:00Z'),
              currentPeriodEnd: new Date('2026-11-30T09:00:00Z'),
            },
            now: new Date(now),
          }),
        ).toStrictEqual(new Date(expected));
      },
    );

    it('buckets Free usage in whole windows anchored at the creation date', () => {
      // 70 days in with a 30-day window → third bucket, starting on day 60.
      expect(
        eventPeriodStart({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: null,
          now: new Date(spaceCreatedAt.getTime() + 70 * DAY_IN_MS),
        }),
      ).toStrictEqual(new Date(spaceCreatedAt.getTime() + 60 * DAY_IN_MS));
    });

    it('treats the whole lifetime as one bucket without a window', () => {
      expect(
        eventPeriodStart({
          feature: feature({ freePeriod: null }),
          spaceCreatedAt,
          cycle: null,
          now: new Date('2026-12-31T00:00:00Z'),
        }),
      ).toStrictEqual(spaceCreatedAt);
    });
  });

  describe('resetsAt', () => {
    const spaceCreatedAt = new Date('2026-01-01T00:00:00Z');

    it('is null for stock-metered features, which have no reset window', () => {
      expect(
        resetsAt({
          feature: feature({ key: 'safe_seats', freePeriod: 30 }),
          spaceCreatedAt,
          cycle: null,
          now: new Date(),
        }),
      ).toBeNull();
    });

    it('is the cycle end when subscribed', () => {
      const currentPeriodEnd = new Date('2026-08-01T00:00:00Z');

      expect(
        resetsAt({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: {
            currentPeriodStart: new Date('2026-07-01T00:00:00Z'),
            currentPeriodEnd,
          },
          now: new Date('2026-07-15T00:00:00Z'),
        }),
      ).toStrictEqual(currentPeriodEnd);
    });

    it('resets the quota when a monthly plan ends, even one from Feb 28 to Mar 31', () => {
      const currentPeriodEnd = new Date('2026-03-31T00:00:00Z');

      expect(
        resetsAt({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: {
            currentPeriodStart: new Date('2026-02-28T00:00:00Z'),
            currentPeriodEnd,
          },
          now: new Date('2026-03-30T00:00:00Z'),
        }),
      ).toStrictEqual(currentPeriodEnd);
    });

    it.each([
      ['the first month', '2026-01-20T00:00:00Z', '2026-02-15T10:30:00Z'],
      [
        'exactly when a new month starts',
        '2026-02-15T10:30:00Z',
        '2026-03-15T10:30:00Z',
      ],
      ['the last month', '2026-12-20T00:00:00Z', '2027-01-15T10:30:00Z'],
      [
        'after the plan ended, before the renewal arrives',
        '2027-02-20T00:00:00Z',
        '2027-01-15T10:30:00Z',
      ],
    ])(
      'resets the quota every month on a yearly plan: %s',
      (_label, now, expected) => {
        expect(
          resetsAt({
            feature: feature({ freePeriod: 30 }),
            spaceCreatedAt,
            cycle: {
              currentPeriodStart: new Date('2026-01-15T10:30:00Z'),
              currentPeriodEnd: new Date('2027-01-15T10:30:00Z'),
            },
            now: new Date(now),
          }),
        ).toStrictEqual(new Date(expected));
      },
    );

    it.each([
      ['the first month', '2026-10-15T00:00:00Z', '2026-11-01T09:00:00Z'],
      ['the second month', '2026-11-15T00:00:00Z', '2026-11-30T09:00:00Z'],
    ])(
      'resets the quota every month on a 60-day trial: %s',
      (_label, now, expected) => {
        expect(
          resetsAt({
            feature: feature({ freePeriod: 30 }),
            spaceCreatedAt,
            cycle: {
              currentPeriodStart: new Date('2026-10-01T09:00:00Z'),
              currentPeriodEnd: new Date('2026-11-30T09:00:00Z'),
            },
            now: new Date(now),
          }),
        ).toStrictEqual(new Date(expected));
      },
    );

    it('resets the quota on the last day of February when the plan starts on the 31st', () => {
      expect(
        resetsAt({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: {
            currentPeriodStart: new Date('2027-01-31T00:00:00Z'),
            currentPeriodEnd: new Date('2028-01-31T00:00:00Z'),
          },
          now: new Date('2027-02-15T00:00:00Z'),
        }),
      ).toStrictEqual(new Date('2027-02-28T00:00:00Z'));
    });

    it('never resets the quota when the plan has no end date', () => {
      expect(
        resetsAt({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: {
            currentPeriodStart: new Date('2026-07-01T00:00:00Z'),
            currentPeriodEnd: null,
          },
          now: new Date('2026-07-15T00:00:00Z'),
        }),
      ).toBeNull();
    });

    it('is one window past the current Free bucket', () => {
      expect(
        resetsAt({
          feature: feature({ freePeriod: 30 }),
          spaceCreatedAt,
          cycle: null,
          now: new Date(spaceCreatedAt.getTime() + 70 * DAY_IN_MS),
        }),
      ).toStrictEqual(new Date(spaceCreatedAt.getTime() + 90 * DAY_IN_MS));
    });

    it('never resets without a window and without a subscription', () => {
      expect(
        resetsAt({
          feature: feature({ freePeriod: null }),
          spaceCreatedAt,
          cycle: null,
          now: new Date(),
        }),
      ).toBeNull();
    });
  });
});
