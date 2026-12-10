// SPDX-License-Identifier: FSL-1.1-MIT
import type { Hex } from 'viem';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import type { NetworkRequest } from '#/datasources/network/entities/network.request.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import type { ISwapsApi } from '#/domain/interfaces/swaps-api.interface';
import type { FullAppData } from '#/modules/swaps/domain/entities/full-app-data.entity';
import type { Order } from '#/modules/swaps/domain/entities/order.entity';
import type { Raw } from '#/validation/entities/raw.entity';

/**
 * Client for the CoW Partner API (partners.cow.fi).
 *
 * The Partner API rejects a request that has no valid `X-API-Key` header.
 */
export class CowSwapApi implements ISwapsApi {
  private readonly networkRequest: NetworkRequest;

  constructor(
    private readonly baseUrl: string,
    apiKey: string,
    private readonly networkService: INetworkService,
    private readonly httpErrorFactory: HttpErrorFactory,
  ) {
    this.networkRequest = { headers: { 'X-API-Key': apiKey } };
  }

  getOrder(uid: string): Promise<Raw<Order>> {
    return this.get<Order>(`/api/v1/orders/${uid}`);
  }

  getOrders(txHash: string): Promise<Raw<Array<Order>>> {
    return this.get<Array<Order>>(`/api/v1/transactions/${txHash}/orders`);
  }

  getFullAppData(appDataHash: Hex): Promise<Raw<FullAppData>> {
    return this.get<FullAppData>(`/api/v1/app_data/${appDataHash}`);
  }

  private async get<T>(path: string): Promise<Raw<T>> {
    try {
      const { data } = await this.networkService.get<T>({
        url: `${this.baseUrl}${path}`,
        networkRequest: this.networkRequest,
      });
      return data;
    } catch (error) {
      throw this.httpErrorFactory.from(error);
    }
  }
}
