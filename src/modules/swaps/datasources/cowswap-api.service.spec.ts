// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { Hex } from 'viem';
import type { MockedObject } from 'vitest';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { CowSwapApi } from '#/modules/swaps/datasources/cowswap-api.service';
import { fullAppDataBuilder } from '#/modules/swaps/domain/entities/__tests__/full-app-data.builder';
import { orderBuilder } from '#/modules/swaps/domain/entities/__tests__/order.builder';
import { rawify } from '#/validation/entities/raw.entity';

const mockNetworkService = vi.mocked({
  get: vi.fn(),
} as MockedObject<INetworkService>);

describe('CowSwapApi', () => {
  let target: CowSwapApi;
  let baseUrl: string;
  let apiKey: string;

  beforeEach(() => {
    vi.resetAllMocks();

    baseUrl = faker.internet.url({ appendSlash: false });
    apiKey = faker.string.hexadecimal({ length: 32 });
    target = new CowSwapApi(
      baseUrl,
      apiKey,
      mockNetworkService,
      new HttpErrorFactory(),
    );
  });

  describe('getOrder', () => {
    it('should get the order with the API key header', async () => {
      const order = orderBuilder().build();
      mockNetworkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(order),
      });

      const actual = await target.getOrder(order.uid);

      expect(actual).toStrictEqual(order);
      expect(mockNetworkService.get).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUrl}/api/v1/orders/${order.uid}`,
        networkRequest: { headers: { 'X-API-Key': apiKey } },
      });
    });
  });

  describe('getOrders', () => {
    it('should get the orders of a transaction with the API key header', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      const orders = [orderBuilder().build(), orderBuilder().build()];
      mockNetworkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(orders),
      });

      const actual = await target.getOrders(txHash);

      expect(actual).toStrictEqual(orders);
      expect(mockNetworkService.get).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUrl}/api/v1/transactions/${txHash}/orders`,
        networkRequest: { headers: { 'X-API-Key': apiKey } },
      });
    });
  });

  describe('getFullAppData', () => {
    it('should get the app data with the API key header', async () => {
      const appDataHash = faker.string.hexadecimal({ length: 64 }) as Hex;
      const fullAppData = fullAppDataBuilder().build();
      mockNetworkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(fullAppData),
      });

      const actual = await target.getFullAppData(appDataHash);

      expect(actual).toStrictEqual(fullAppData);
      expect(mockNetworkService.get).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUrl}/api/v1/app_data/${appDataHash}`,
        networkRequest: { headers: { 'X-API-Key': apiKey } },
      });
    });
  });

  it('should forward the error status of a rejected request', async () => {
    const uid = faker.string.hexadecimal({ length: 112 });
    const status = faker.internet.httpStatusCode({ types: ['clientError'] });
    mockNetworkService.get.mockRejectedValueOnce(
      new NetworkResponseError(
        new URL(`${baseUrl}/api/v1/orders/${uid}`),
        { status } as Response,
        { message: faker.lorem.sentence() },
      ),
    );

    const error = await target.getOrder(uid).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(DataSourceError);
    expect(error).toHaveProperty('code', status);
  });
});
