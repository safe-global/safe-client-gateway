// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { Hex } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheFirstDataSource } from '#/datasources/cache/cache.first.data.source';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { CowSwapApi } from '#/modules/swaps/datasources/cowswap-api.service';
import { fullAppDataBuilder } from '#/modules/swaps/domain/entities/__tests__/full-app-data.builder';
import {
  orderBuilder,
  toJson,
} from '#/modules/swaps/domain/entities/__tests__/order.builder';
import { OrderStatus } from '#/modules/swaps/domain/entities/order.entity';
import { rawify } from '#/validation/entities/raw.entity';

const mockNetworkService = vi.mocked({
  get: vi.fn(),
} as MockedObject<INetworkService>);

const mockLoggingService = {
  debug: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const FINAL_STATUSES = [
  OrderStatus.Fulfilled,
  OrderStatus.Cancelled,
  OrderStatus.Expired,
];
const NOT_FINAL_STATUSES = [
  OrderStatus.Open,
  OrderStatus.PreSignaturePending,
  OrderStatus.Unknown,
];

describe('CowSwapApi', () => {
  let target: CowSwapApi;
  let fakeCacheService: FakeCacheService;
  let baseUrl: string;
  let apiKey: string;

  beforeEach(() => {
    vi.resetAllMocks();

    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('features.debugLogs', false);
    fakeConfigurationService.set('features.configHooksDebugLogs', false);
    fakeCacheService = new FakeCacheService();
    baseUrl = faker.internet.url({ appendSlash: false });
    apiKey = faker.string.hexadecimal({ length: 32 });
    target = new CowSwapApi({
      chainId: faker.string.numeric(),
      baseUrl,
      apiKey,
      cacheService: fakeCacheService,
      dataSource: new CacheFirstDataSource(
        fakeCacheService,
        mockNetworkService,
        mockLoggingService,
        fakeConfigurationService,
      ),
      httpErrorFactory: new HttpErrorFactory(),
      expireTimeSeconds: faker.number.int({ min: 1 }),
      notFoundExpireTimeSeconds: 0,
    });
  });

  describe('getOrder', () => {
    it('should get the order with the API key header', async () => {
      const order = orderBuilder().build();
      mockNetworkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(toJson(order)),
      });

      const actual = await target.getOrder(order.uid);

      expect(actual).toStrictEqual(toJson(order));
      expect(mockNetworkService.get).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUrl}/api/v1/orders/${order.uid}`,
        networkRequest: { headers: { 'X-API-Key': apiKey } },
      });
    });

    it.each(FINAL_STATUSES)('should cache a %s order', async (status) => {
      const order = orderBuilder().with('status', status).build();
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(toJson(order)),
      });

      await target.getOrder(order.uid);
      const actual = await target.getOrder(order.uid);

      expect(actual).toStrictEqual(toJson(order));
      expect(mockNetworkService.get).toHaveBeenCalledOnce();
    });

    it.each(NOT_FINAL_STATUSES)(
      'should not cache a %s order',
      async (status) => {
        const order = orderBuilder().with('status', status).build();
        mockNetworkService.get.mockResolvedValue({
          status: 200,
          data: rawify(toJson(order)),
        });

        await target.getOrder(order.uid);
        await target.getOrder(order.uid);

        expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
        expect(fakeCacheService.keyCount()).toBe(0);
      },
    );
  });

  describe('getOrders', () => {
    it('should get the orders of a transaction with the API key header', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      const orders = [orderBuilder().build(), orderBuilder().build()];
      mockNetworkService.get.mockResolvedValueOnce({
        status: 200,
        data: rawify(orders.map(toJson)),
      });

      const actual = await target.getOrders(txHash);

      expect(actual).toStrictEqual(orders.map(toJson));
      expect(mockNetworkService.get).toHaveBeenCalledExactlyOnceWith({
        url: `${baseUrl}/api/v1/transactions/${txHash}/orders`,
        networkRequest: { headers: { 'X-API-Key': apiKey } },
      });
    });

    it('should cache the orders if all of them are final', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      const orders = FINAL_STATUSES.map((status) => {
        return orderBuilder().with('status', status).build();
      });
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(orders.map(toJson)),
      });

      await target.getOrders(txHash);
      const actual = await target.getOrders(txHash);

      expect(actual).toStrictEqual(orders.map(toJson));
      expect(mockNetworkService.get).toHaveBeenCalledOnce();
    });

    it('should not cache the orders if one of them is not final', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      const orders = [
        orderBuilder().with('status', OrderStatus.Fulfilled).build(),
        orderBuilder()
          .with('status', faker.helpers.arrayElement(NOT_FINAL_STATUSES))
          .build(),
      ];
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(orders.map(toJson)),
      });

      await target.getOrders(txHash);
      await target.getOrders(txHash);

      expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
      expect(fakeCacheService.keyCount()).toBe(0);
    });

    it('should not cache an empty list of orders', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify([]),
      });

      await target.getOrders(txHash);
      await target.getOrders(txHash);

      expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
      expect(fakeCacheService.keyCount()).toBe(0);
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

    it('should cache the app data', async () => {
      const appDataHash = faker.string.hexadecimal({ length: 64 }) as Hex;
      const fullAppData = fullAppDataBuilder().build();
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(fullAppData),
      });

      await target.getFullAppData(appDataHash);
      const actual = await target.getFullAppData(appDataHash);

      expect(actual).toStrictEqual(fullAppData);
      expect(mockNetworkService.get).toHaveBeenCalledOnce();
    });
  });

  describe('clear methods', () => {
    it('should delete the cached order', async () => {
      const order = orderBuilder()
        .with('status', OrderStatus.Fulfilled)
        .build();
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(toJson(order)),
      });
      await target.getOrder(order.uid);

      await target.clearOrder(order.uid);
      await target.getOrder(order.uid);

      expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
    });

    it('should delete the cached orders of a transaction', async () => {
      const txHash = faker.string.hexadecimal({ length: 64 });
      const orders = [
        orderBuilder().with('status', OrderStatus.Fulfilled).build(),
      ];
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(orders.map(toJson)),
      });
      await target.getOrders(txHash);

      await target.clearOrders(txHash);
      await target.getOrders(txHash);

      expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
    });

    it('should delete the cached app data', async () => {
      const appDataHash = faker.string.hexadecimal({ length: 64 }) as Hex;
      mockNetworkService.get.mockResolvedValue({
        status: 200,
        data: rawify(fullAppDataBuilder().build()),
      });
      await target.getFullAppData(appDataHash);

      await target.clearFullAppData(appDataHash);
      await target.getFullAppData(appDataHash);

      expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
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

  it('should not cache a rejected request', async () => {
    const uid = faker.string.hexadecimal({ length: 112 });
    const status = faker.helpers.arrayElement([404, 429, 500, 503]);
    mockNetworkService.get.mockRejectedValue(
      new NetworkResponseError(
        new URL(`${baseUrl}/api/v1/orders/${uid}`),
        { status } as Response,
        { message: faker.lorem.sentence() },
      ),
    );

    await expect(target.getOrder(uid)).rejects.toThrow(DataSourceError);
    await expect(target.getOrder(uid)).rejects.toThrow(DataSourceError);

    expect(mockNetworkService.get).toHaveBeenCalledTimes(2);
    expect(fakeCacheService.keyCount()).toBe(0);
  });
});
