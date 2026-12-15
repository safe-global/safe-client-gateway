// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { Address } from 'viem';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { SponsoredRelayDenialReason } from '#/modules/relay/domain/entities/sponsored-relay-denial.entity';
import { InvalidTransferError } from '#/modules/relay/domain/errors/invalid-transfer.error';
import { RelayLimitReachedError } from '#/modules/relay/domain/errors/relay-limit-reached.error';
import { SponsoredRelayLimiter } from '#/modules/relay/domain/sponsored-relay-limiter.service';

const mockLoggingService = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

function fakeAddress(): Address {
  return getAddress(faker.finance.ethereumAddress());
}

function providerRefusal(): DataSourceError {
  return new DataSourceError(
    faker.lorem.sentence(),
    faker.number.int({ min: 400, max: 499 }),
  );
}

describe('SponsoredRelayLimiter', () => {
  let cacheService: FakeCacheService;
  let configurationService: FakeConfigurationService;
  let chainId: string;
  let chainCap: number;
  let windowSeconds: number;
  let chainCapWindowSeconds: number;
  let warningPercent: number;

  function createTarget(): SponsoredRelayLimiter {
    return new SponsoredRelayLimiter(
      cacheService,
      mockLoggingService,
      configurationService,
    );
  }

  function getAddressCount(address: Address): Promise<string | null> {
    return cacheService.hGet(
      CacheRouter.getRelayCacheDir({ chainId, address }),
    );
  }

  function getChainCount(): Promise<string | null> {
    return cacheService.hGet(CacheRouter.getSponsoredRelaysCacheDir(chainId));
  }

  beforeEach(() => {
    cacheService = new FakeCacheService();
    configurationService = new FakeConfigurationService();
    chainId = faker.string.numeric();
    chainCap = faker.number.int({ min: 20, max: 100 });
    windowSeconds = faker.number.int({ min: 1 });
    chainCapWindowSeconds = faker.number.int({ min: 1 });
    configurationService.set('relay.sponsorship.enabled', true);
    configurationService.set('relay.sponsorship.chainCap', chainCap);
    configurationService.set(
      'relay.sponsorship.chainCapWindowSeconds',
      chainCapWindowSeconds,
    );
    // At most half, so the warning count stays below the cap.
    warningPercent = faker.number.int({ min: 1, max: 50 });
    configurationService.set(
      'relay.sponsorship.chainCapWarningPercent',
      warningPercent,
    );
  });

  describe('relayWithinLimits', () => {
    it('reserves every address and the chain before relaying', async () => {
      const target = createTarget();
      const limits = faker.helpers.multiple(
        () => ({ address: fakeAddress(), limit: faker.number.int({ min: 1 }) }),
        { count: { min: 1, max: 3 } },
      );
      const relayResult = faker.string.uuid();
      const relay = vi.fn(async () => {
        // Counted before the relay goes out, not after it returns.
        for (const { address } of limits) {
          await expect(getAddressCount(address)).resolves.toBe('1');
        }
        await expect(getChainCount()).resolves.toBe('1');
        return relayResult;
      });

      await expect(
        target.relayWithinLimits({ chainId, limits, windowSeconds }, relay),
      ).resolves.toBe(relayResult);

      expect(relay).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.info).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayAdmitted,
        chainId,
        chainCount: 1,
        chainCap,
        addressUsage: limits.map((limit) => ({ ...limit, count: 1 })),
      });
    });

    it('reserves the addresses for their window and the chain for the chain window', async () => {
      const target = createTarget();
      const limits = faker.helpers.multiple(
        () => ({ address: fakeAddress(), limit: faker.number.int({ min: 1 }) }),
        { count: { min: 1, max: 3 } },
      );
      const hIncrementIfBelow = vi.spyOn(cacheService, 'hIncrementIfBelow');

      await target.relayWithinLimits(
        { chainId, limits, windowSeconds },
        vi.fn().mockResolvedValue(faker.string.uuid()),
      );

      expect(hIncrementIfBelow.mock.calls).toEqual([
        ...limits.map(({ address, limit }) => [
          CacheRouter.getRelayCacheDir({ chainId, address }),
          limit,
          windowSeconds,
        ]),
        [
          CacheRouter.getSponsoredRelaysCacheDir(chainId),
          chainCap,
          chainCapWindowSeconds,
        ],
      ]);
    });

    it('refuses a relay that limits no address', async () => {
      const target = createTarget();
      const relay = vi.fn();

      await expect(
        target.relayWithinLimits({ chainId, limits: [], windowSeconds }, relay),
      ).rejects.toThrow(InvalidTransferError);

      expect(relay).not.toHaveBeenCalled();
      expect(cacheService.keyCount()).toBe(0);
    });

    it('admits at most the limit when requests run concurrently', async () => {
      const target = createTarget();
      const address = fakeAddress();
      const limit = faker.number.int({ min: 1, max: 5 });
      const attempts = limit + faker.number.int({ min: 5, max: 10 });
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());

      const results = await Promise.allSettled(
        Array.from({ length: attempts }, () =>
          target.relayWithinLimits(
            { chainId, limits: [{ address, limit }], windowSeconds },
            relay,
          ),
        ),
      );

      expect(relay).toHaveBeenCalledTimes(limit);
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(rejected).toHaveLength(attempts - limit);
      for (const result of rejected) {
        expect(result.reason).toEqual(
          new RelayLimitReachedError(address, limit, limit),
        );
      }
      await expect(getAddressCount(address)).resolves.toBe(limit.toString());
      await expect(getChainCount()).resolves.toBe(limit.toString());
    });

    it('refuses an address at its limit without relaying or using the chain cap', async () => {
      const target = createTarget();
      const address = fakeAddress();
      const limit = faker.number.int({ min: 1, max: 5 });
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());
      for (let i = 0; i < limit; i++) {
        await target.relayWithinLimits(
          { chainId, limits: [{ address, limit }], windowSeconds },
          relay,
        );
      }
      relay.mockClear();

      await expect(
        target.relayWithinLimits(
          { chainId, limits: [{ address, limit }], windowSeconds },
          relay,
        ),
      ).rejects.toThrow(new RelayLimitReachedError(address, limit, limit));

      expect(relay).not.toHaveBeenCalled();
      await expect(getChainCount()).resolves.toBe(limit.toString());
      expect(mockLoggingService.info).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayDenied,
        chainId,
        reason: SponsoredRelayDenialReason.AddressLimitReached,
        address,
        addressCount: limit,
        addressLimit: limit,
        chainCap,
      });
    });

    it('releases the other addresses when one is at its limit', async () => {
      const target = createTarget();
      const free = fakeAddress();
      const exhausted = fakeAddress();
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [
              { address: free, limit: faker.number.int({ min: 1 }) },
              { address: exhausted, limit: 0 },
            ],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(new RelayLimitReachedError(exhausted, 0, 0));

      expect(relay).not.toHaveBeenCalled();
      await expect(getAddressCount(free)).resolves.toBe('0');
      await expect(getChainCount()).resolves.toBeNull();
    });

    it('releases the reservation and rethrows when the provider refuses the relay', async () => {
      const target = createTarget();
      const address = fakeAddress();
      const error = providerRefusal();
      const relay = vi.fn().mockRejectedValue(error);

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [{ address, limit: faker.number.int({ min: 1 }) }],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(error);

      await expect(getAddressCount(address)).resolves.toBe('0');
      await expect(getChainCount()).resolves.toBe('0');
      expect(mockLoggingService.info).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: LogType.SponsoredRelayAdmitted }),
      );
    });

    it.each([
      [
        'the provider fails',
        (): Error =>
          new DataSourceError(
            faker.lorem.sentence(),
            faker.number.int({ min: 500, max: 599 }),
          ),
      ],
      [
        'the error has no status',
        (): Error => new DataSourceError(faker.lorem.sentence()),
      ],
      [
        'the relay throws otherwise',
        (): Error => new Error(faker.lorem.sentence()),
      ],
    ])('keeps the reservation and rethrows when %s', async (_, createError) => {
      const target = createTarget();
      const address = fakeAddress();
      const limit = faker.number.int({ min: 1 });
      const error = createError();

      await expect(
        target.relayWithinLimits(
          { chainId, limits: [{ address, limit }], windowSeconds },
          vi.fn().mockRejectedValue(error),
        ),
      ).rejects.toThrow(error);

      await expect(getAddressCount(address)).resolves.toBe('1');
      await expect(getChainCount()).resolves.toBe('1');
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayUnconfirmed,
        chainId,
        chainCount: 1,
        chainCap,
        addressUsage: [{ address, limit, count: 1 }],
        message: error.message,
      });
    });

    it('logs a release that fails and still rethrows the relay error', async () => {
      const target = createTarget();
      const error = providerRefusal();
      const releaseError = new Error(faker.lorem.sentence());
      vi.spyOn(cacheService, 'hDecrementIfPositive').mockRejectedValue(
        releaseError,
      );

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [
              { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
            ],
            windowSeconds,
          },
          vi.fn().mockRejectedValue(error),
        ),
      ).rejects.toThrow(error);

      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayNotReleased,
        chainId,
        message: releaseError.message,
      });
    });

    it('releases the addresses and rethrows when an address reservation fails', async () => {
      const target = createTarget();
      const reserved = fakeAddress();
      const failed = fakeAddress();
      const cacheError = new Error(faker.lorem.sentence());
      const relay = vi.fn();
      vi.spyOn(cacheService, 'hIncrementIfBelow')
        .mockImplementationOnce(FakeCacheService.prototype.hIncrementIfBelow)
        .mockRejectedValueOnce(cacheError);

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [
              { address: reserved, limit: faker.number.int({ min: 1 }) },
              { address: failed, limit: faker.number.int({ min: 1 }) },
            ],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(cacheError);

      expect(relay).not.toHaveBeenCalled();
      await expect(getAddressCount(reserved)).resolves.toBe('0');
      await expect(getAddressCount(failed)).resolves.toBeNull();
      await expect(getChainCount()).resolves.toBeNull();
    });

    it('releases the addresses and rethrows when the chain reservation fails', async () => {
      const target = createTarget();
      const address = fakeAddress();
      const cacheError = new Error(faker.lorem.sentence());
      const relay = vi.fn();
      vi.spyOn(cacheService, 'hIncrementIfBelow')
        .mockImplementationOnce(FakeCacheService.prototype.hIncrementIfBelow)
        .mockRejectedValueOnce(cacheError);

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [{ address, limit: faker.number.int({ min: 1 }) }],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(cacheError);

      expect(relay).not.toHaveBeenCalled();
      await expect(getAddressCount(address)).resolves.toBe('0');
    });

    it('refuses every address once the chain cap is reached', async () => {
      const target = createTarget();
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());
      for (let i = 0; i < chainCap; i++) {
        await target.relayWithinLimits(
          {
            chainId,
            limits: [
              { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
            ],
            windowSeconds,
          },
          relay,
        );
      }
      relay.mockClear();
      const address = fakeAddress();

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [{ address, limit: faker.number.int({ min: 1 }) }],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(
        new RelayLimitReachedError(address, chainCap, chainCap),
      );

      expect(relay).not.toHaveBeenCalled();
      await expect(getAddressCount(address)).resolves.toBe('0');
      expect(mockLoggingService.info).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayDenied,
        chainId,
        reason: SponsoredRelayDenialReason.ChainCapReached,
        chainCount: chainCap,
        chainCap,
      });
    });

    it('keeps the chain cap per chain', async () => {
      configurationService.set('relay.sponsorship.chainCap', 1);
      const target = createTarget();
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());
      await target.relayWithinLimits(
        {
          chainId,
          limits: [
            { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
          ],
          windowSeconds,
        },
        relay,
      );

      await target.relayWithinLimits(
        {
          chainId: `${chainId}1`,
          limits: [
            { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
          ],
          windowSeconds,
        },
        relay,
      );

      expect(relay).toHaveBeenCalledTimes(2);
    });

    it('logs a warning at the threshold and an error when the cap is exhausted, once each', async () => {
      const target = createTarget();
      const relay = vi.fn().mockResolvedValue(faker.string.uuid());

      for (let i = 0; i <= chainCap; i++) {
        await target
          .relayWithinLimits(
            {
              chainId,
              limits: [
                { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
              ],
              windowSeconds,
            },
            relay,
          )
          .catch(() => undefined);
      }

      expect(mockLoggingService.warn).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.warn).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayCapWarning,
        chainId,
        chainCount: Math.ceil((chainCap * warningPercent) / 100),
        chainCap,
      });
      expect(mockLoggingService.error).toHaveBeenCalledTimes(1);
      expect(mockLoggingService.error).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayCapExhausted,
        chainId,
        chainCount: chainCap,
        chainCap,
      });
    });

    it('refuses every sponsored relay when sponsorship is disabled', async () => {
      configurationService.set('relay.sponsorship.enabled', false);
      const target = createTarget();
      const address = fakeAddress();
      const relay = vi.fn();

      await expect(
        target.relayWithinLimits(
          {
            chainId,
            limits: [{ address, limit: faker.number.int({ min: 1 }) }],
            windowSeconds,
          },
          relay,
        ),
      ).rejects.toThrow(new RelayLimitReachedError(address, 0, 0));

      expect(relay).not.toHaveBeenCalled();
      expect(cacheService.keyCount()).toBe(0);
      expect(mockLoggingService.info).toHaveBeenCalledWith({
        type: LogType.SponsoredRelayDenied,
        chainId,
        reason: SponsoredRelayDenialReason.SponsorshipDisabled,
        chainCap,
      });
    });
  });

  describe('isAvailable', () => {
    it('is available while the chain cap is not reached', async () => {
      const target = createTarget();

      await expect(target.isAvailable(chainId)).resolves.toBe(true);
    });

    it('is unavailable once the chain cap is reached', async () => {
      configurationService.set('relay.sponsorship.chainCap', 1);
      const target = createTarget();
      await target.relayWithinLimits(
        {
          chainId,
          limits: [
            { address: fakeAddress(), limit: faker.number.int({ min: 1 }) },
          ],
          windowSeconds,
        },
        vi.fn().mockResolvedValue(faker.string.uuid()),
      );

      await expect(target.isAvailable(chainId)).resolves.toBe(false);
    });

    it('is unavailable when sponsorship is disabled', async () => {
      configurationService.set('relay.sponsorship.enabled', false);
      const target = createTarget();

      await expect(target.isAvailable(chainId)).resolves.toBe(false);
    });
  });

  describe('getAddressCount', () => {
    it('returns the relays the address used', async () => {
      const target = createTarget();
      const address = fakeAddress();
      const count = faker.number.int({ min: 1, max: 5 });
      for (let i = 0; i < count; i++) {
        await target.relayWithinLimits(
          { chainId, limits: [{ address, limit: count }], windowSeconds },
          vi.fn().mockResolvedValue(faker.string.uuid()),
        );
      }

      await expect(target.getAddressCount({ chainId, address })).resolves.toBe(
        count,
      );
    });

    it('returns 0 for an address without relays', async () => {
      const target = createTarget();

      await expect(
        target.getAddressCount({ chainId, address: fakeAddress() }),
      ).resolves.toBe(0);
    });
  });
});
