// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import type { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { ISwapsApi } from '#/domain/interfaces/swaps-api.interface';
import type { FullAppData } from '#/modules/swaps/domain/entities/full-app-data.entity';
import {
  type Order,
  OrderStatus,
} from '#/modules/swaps/domain/entities/order.entity';
import type { Raw } from '#/validation/entities/raw.entity';

/**
 * Order statuses after which CoW no longer changes an order.
 */
const FINAL_ORDER_STATUSES: ReadonlySet<unknown> = new Set([
  OrderStatus.Fulfilled,
  OrderStatus.Cancelled,
  OrderStatus.Expired,
]);

/**
 * Client for the CoW Partner API (partners.cow.fi).
 *
 * The Partner API rejects a request that has no valid `X-API-Key` header.
 *
 * Only data that can no longer change is cached: app data (addressed by its
 * hash) and orders in a final state. Open orders are always fetched live.
 * No event invalidates these entries, so they live until their TTL expires
 * unless one of the clear* methods deletes them.
 */
export class CowSwapApi implements ISwapsApi {
  constructor(
    private readonly args: {
      chainId: string;
      baseUrl: string;
      apiKey: string;
      dataSource: CacheFirstDataSource;
      cacheService: ICacheService;
      httpErrorFactory: HttpErrorFactory;
      expireTimeSeconds: number;
      notFoundExpireTimeSeconds: number;
    },
  ) {}

  getOrder(uid: string): Promise<Raw<Order>> {
    return this.get<Order>({
      path: `/api/v1/orders/${uid}`,
      cacheDir: CacheRouter.getSwapsOrderCacheDir({
        chainId: this.args.chainId,
        orderUid: uid,
      }),
      shouldCache: isFinalOrder,
    });
  }

  getOrders(txHash: string): Promise<Raw<Array<Order>>> {
    return this.get<Array<Order>>({
      path: `/api/v1/transactions/${txHash}/orders`,
      cacheDir: CacheRouter.getSwapsTransactionOrdersCacheDir({
        chainId: this.args.chainId,
        txHash,
      }),
      shouldCache: areFinalOrders,
    });
  }

  getFullAppData(appDataHash: Hex): Promise<Raw<FullAppData>> {
    return this.get<FullAppData>({
      path: `/api/v1/app_data/${appDataHash}`,
      cacheDir: CacheRouter.getSwapsFullAppDataCacheDir({
        chainId: this.args.chainId,
        appDataHash,
      }),
      shouldCache: () => true,
    });
  }

  /**
   * Deletes the cached order with the given {@link uid}.
   */
  async clearOrder(uid: string): Promise<void> {
    const key = CacheRouter.getSwapsOrderCacheKey({
      chainId: this.args.chainId,
      orderUid: uid,
    });
    await this.args.cacheService.deleteByKey(key);
  }

  /**
   * Deletes the cached orders of the transaction with the given {@link txHash}.
   */
  async clearOrders(txHash: string): Promise<void> {
    const key = CacheRouter.getSwapsTransactionOrdersCacheKey({
      chainId: this.args.chainId,
      txHash,
    });
    await this.args.cacheService.deleteByKey(key);
  }

  /**
   * Deletes the cached app data with the given {@link appDataHash}.
   */
  async clearFullAppData(appDataHash: Hex): Promise<void> {
    const key = CacheRouter.getSwapsFullAppDataCacheKey({
      chainId: this.args.chainId,
      appDataHash,
    });
    await this.args.cacheService.deleteByKey(key);
  }

  private async get<T>(request: {
    path: string;
    cacheDir: CacheDir;
    shouldCache: (data: Raw<T>) => boolean;
  }): Promise<Raw<T>> {
    try {
      return await this.args.dataSource.get<T>({
        cacheDir: request.cacheDir,
        url: `${this.args.baseUrl}${request.path}`,
        networkRequest: { headers: { 'X-API-Key': this.args.apiKey } },
        expireTimeSeconds: this.args.expireTimeSeconds,
        notFoundExpireTimeSeconds: this.args.notFoundExpireTimeSeconds,
        shouldCache: request.shouldCache,
      });
    } catch (error) {
      throw this.args.httpErrorFactory.from(error);
    }
  }
}

function isFinalOrder(order: unknown): boolean {
  return (
    typeof order === 'object' &&
    order !== null &&
    'status' in order &&
    FINAL_ORDER_STATUSES.has(order.status)
  );
}

/**
 * An empty list is not cached: CoW may not have indexed the transaction yet.
 */
function areFinalOrders(orders: unknown): boolean {
  return (
    Array.isArray(orders) && orders.length > 0 && orders.every(isFinalOrder)
  );
}
