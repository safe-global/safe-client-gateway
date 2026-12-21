// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  areCacheableOrders,
  isCacheableOrder,
  type OrderCacheOptions,
} from '#/modules/swaps/datasources/order-cache.helper';
import {
  orderBuilder,
  toJson,
} from '#/modules/swaps/domain/entities/__tests__/order.builder';
import { OrderStatus } from '#/modules/swaps/domain/entities/order.entity';

const SETTLING_STATUSES = [OrderStatus.Cancelled, OrderStatus.Expired];
const OPEN_STATUSES = [
  OrderStatus.Open,
  OrderStatus.PreSignaturePending,
  OrderStatus.Unknown,
];

describe('order-cache.helper', () => {
  let options: OrderCacheOptions;
  let nowSeconds: number;

  beforeEach(() => {
    options = {
      nowMs: faker.date.recent().getTime(),
      settledAfterSeconds: faker.number.int({ min: 60, max: 3_600 }),
    };
    nowSeconds = Math.floor(options.nowMs / 1_000);
  });

  function rawOrder(status: OrderStatus, validTo: number): unknown {
    return toJson(
      orderBuilder().with('status', status).with('validTo', validTo).build(),
    );
  }

  describe('isCacheableOrder', () => {
    it('should cache a fulfilled order, even if validTo is in the future', () => {
      const order = rawOrder(OrderStatus.Fulfilled, nowSeconds + 60);

      expect(isCacheableOrder(order, options)).toBe(true);
    });

    it.each(SETTLING_STATUSES)(
      'should cache a %s order once validTo is settledAfterSeconds in the past',
      (status) => {
        const validTo = nowSeconds - options.settledAfterSeconds;
        const order = rawOrder(status, validTo);

        expect(isCacheableOrder(order, options)).toBe(true);
      },
    );

    it.each(SETTLING_STATUSES)(
      'should not cache a %s order that can still become fulfilled',
      (status) => {
        const validTo = nowSeconds - options.settledAfterSeconds + 1;
        const order = rawOrder(status, validTo);

        expect(isCacheableOrder(order, options)).toBe(false);
      },
    );

    it.each(OPEN_STATUSES)('should not cache a %s order', (status) => {
      const validTo = nowSeconds - options.settledAfterSeconds - 1;
      const order = rawOrder(status, validTo);

      expect(isCacheableOrder(order, options)).toBe(false);
    });

    it.each([null, faker.string.alpha(), {}])(
      'should not cache a payload that is not an order: %s',
      (payload) => {
        expect(isCacheableOrder(payload, options)).toBe(false);
      },
    );

    it('should not cache a cancelled order without a numeric validTo', () => {
      const order = { status: OrderStatus.Cancelled, validTo: null };

      expect(isCacheableOrder(order, options)).toBe(false);
    });
  });

  describe('areCacheableOrders', () => {
    it('should cache the orders if every order can be cached', () => {
      const orders = [
        rawOrder(OrderStatus.Fulfilled, nowSeconds),
        rawOrder(
          faker.helpers.arrayElement(SETTLING_STATUSES),
          nowSeconds - options.settledAfterSeconds,
        ),
      ];

      expect(areCacheableOrders(orders, options)).toBe(true);
    });

    it('should not cache the orders if one order can still change', () => {
      const orders = [
        rawOrder(OrderStatus.Fulfilled, nowSeconds),
        rawOrder(faker.helpers.arrayElement(OPEN_STATUSES), nowSeconds),
      ];

      expect(areCacheableOrders(orders, options)).toBe(false);
    });

    it('should not cache an empty list', () => {
      expect(areCacheableOrders([], options)).toBe(false);
    });

    it('should not cache a payload that is not a list', () => {
      const order = rawOrder(OrderStatus.Fulfilled, nowSeconds);

      expect(areCacheableOrders(order, options)).toBe(false);
    });
  });
});
