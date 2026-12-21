// SPDX-License-Identifier: FSL-1.1-MIT
import { OrderStatus } from '#/modules/swaps/domain/entities/order.entity';

/**
 * Statuses that CoW can still change after it reports them: a soft cancel
 * does not stop a settlement that is already in flight, and an order shows
 * as expired until CoW indexes a settlement that happened before validTo.
 */
const SETTLING_ORDER_STATUSES: ReadonlySet<unknown> = new Set([
  OrderStatus.Cancelled,
  OrderStatus.Expired,
]);

/**
 * Options to decide whether a raw CoW order can no longer change.
 *
 * @property nowMs - current time, in milliseconds
 * @property settledAfterSeconds - time after validTo from which a cancelled
 *   or expired order can no longer become fulfilled
 */
export type OrderCacheOptions = {
  nowMs: number;
  settledAfterSeconds: number;
};

/**
 * Checks whether a raw CoW order can no longer change, so it can be cached.
 *
 * A fulfilled order is final. A cancelled or expired order is final only
 * once validTo is {@link OrderCacheOptions.settledAfterSeconds} in the past.
 * Any other status (e.g. open) can still change.
 *
 * @param order - the raw order payload from the CoW API
 * @param options - see {@link OrderCacheOptions}
 * @returns true if the order can be cached
 */
export function isCacheableOrder(
  order: unknown,
  options: OrderCacheOptions,
): boolean {
  if (typeof order !== 'object' || order === null || !('status' in order)) {
    return false;
  }
  if (order.status === OrderStatus.Fulfilled) {
    return true;
  }
  if (!SETTLING_ORDER_STATUSES.has(order.status)) {
    return false;
  }
  if (!('validTo' in order) || typeof order.validTo !== 'number') {
    return false;
  }
  const settledAtMs = (order.validTo + options.settledAfterSeconds) * 1_000;
  return options.nowMs >= settledAtMs;
}

/**
 * Checks whether the raw orders of a transaction can be cached.
 *
 * An empty list is not cached: CoW may not have indexed the transaction yet.
 *
 * @param orders - the raw orders payload from the CoW API
 * @param options - see {@link OrderCacheOptions}
 * @returns true if the list is not empty and every order can be cached
 */
export function areCacheableOrders(
  orders: unknown,
  options: OrderCacheOptions,
): boolean {
  return (
    Array.isArray(orders) &&
    orders.length > 0 &&
    orders.every((order) => isCacheableOrder(order, options))
  );
}
