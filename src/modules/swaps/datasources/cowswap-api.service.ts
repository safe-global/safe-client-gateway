// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import type { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { CacheRouter } from '#/datasources/cache/cache.router';
import type { ICacheService } from '#/datasources/cache/cache.service.interface';
import type { CacheDir } from '#/datasources/cache/entities/cache-dir.entity';
import type { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { ISwapsApi } from '#/domain/interfaces/swaps-api.interface';
import {
  areCacheableOrders,
  isCacheableOrder,
  type OrderCacheOptions,
} from '#/modules/swaps/datasources/order-cache.helper';
import type { FullAppData } from '#/modules/swaps/domain/entities/full-app-data.entity';
import type { Order } from '#/modules/swaps/domain/entities/order.entity';
import type { Raw } from '#/validation/entities/raw.entity';

/**
 * Client for the CoW Partner API (partners.cow.fi).
 *
 * The Partner API rejects a request that has no valid `X-API-Key` header.
 *
 * Only data that can no longer change is cached: app data (addressed by its
 * hash) and orders that can no longer change (see {@link isCacheableOrder}).
 * Open orders are always fetched live.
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
      settledAfterSeconds: number;
    },
  ) {}

  getOrder(uid: string): Promise<Raw<Order>> {
    return this.get<Order>({
      path: `/api/v1/orders/${uid}`,
      cacheDir: CacheRouter.getSwapsOrderCacheDir({
        chainId: this.args.chainId,
        orderUid: uid,
      }),
      shouldCache: (order) => {
        return isCacheableOrder(order, this.getOrderCacheOptions());
      },
    });
  }

  getOrders(txHash: string): Promise<Raw<Array<Order>>> {
    return this.get<Array<Order>>({
      path: `/api/v1/transactions/${txHash}/orders`,
      cacheDir: CacheRouter.getSwapsTransactionOrdersCacheDir({
        chainId: this.args.chainId,
        txHash,
      }),
      shouldCache: (orders) => {
        return areCacheableOrders(orders, this.getOrderCacheOptions());
      },
    });
  }

  getFullAppData(appDataHash: Hex): Promise<Raw<FullAppData>> {
    return this.get<FullAppData>({
      path: `/api/v1/app_data/${appDataHash}`,
      cacheDir: CacheRouter.getSwapsFullAppDataCacheDir({
        chainId: this.args.chainId,
        appDataHash,
      }),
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

  private getOrderCacheOptions(): OrderCacheOptions {
    return {
      nowMs: Date.now(),
      settledAfterSeconds: this.args.settledAfterSeconds,
    };
  }

  private async get<T>(request: {
    path: string;
    cacheDir: CacheDir;
    shouldCache?: (data: Raw<T>) => boolean;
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
