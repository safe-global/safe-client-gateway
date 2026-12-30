// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { Address, Hex } from 'viem';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { IRelayApi } from '#/domain/interfaces/relay-api.interface';
import type { ILoggingService } from '#/logging/logging.interface';
import { RelayLimitReachedError } from '#/modules/relay/domain/errors/relay-limit-reached.error';
import { RelaySimulationFailedError } from '#/modules/relay/domain/errors/relay-simulation-failed.error';
import type { LimitAddressesMapper } from '#/modules/relay/domain/limit-addresses.mapper';
import { DailyLimitRelayer } from '#/modules/relay/domain/relayers/daily-limit.relayer';
import type { SafeCallVerifier } from '#/modules/relay/domain/safe-call-verifier.service';
import { SponsoredRelayLimiter } from '#/modules/relay/domain/sponsored-relay-limiter.service';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { rawify } from '#/validation/entities/raw.entity';

const mockLoggingService = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
} as MockedObject<ILoggingService>;

const mockRelayApi = {
  relay: vi.fn(),
} as unknown as MockedObject<IRelayApi>;

const mockLimitAddressesMapper = {
  resolveTarget: vi.fn(),
} as unknown as MockedObject<LimitAddressesMapper>;

const mockSafeRepository = {
  isSafe: vi.fn(),
} as unknown as MockedObject<ISafeRepository>;

const mockSafeCallVerifier = {
  verify: vi.fn(),
} as unknown as MockedObject<SafeCallVerifier>;

function fakeAddress(): Address {
  return getAddress(faker.finance.ethereumAddress());
}

describe('DailyLimitRelayer', () => {
  let configurationService: FakeConfigurationService;
  let cacheService: FakeCacheService;
  let limit: number;
  let ttlSeconds: number;
  let chainId: string;
  let relayArgs: {
    version: string;
    chainId: string;
    to: Address;
    data: Hex;
    gasLimit: bigint | null;
  };

  function createTarget(): DailyLimitRelayer {
    const limiter = new SponsoredRelayLimiter(
      cacheService,
      mockLoggingService,
      configurationService,
      mockSafeRepository,
    );
    return new DailyLimitRelayer(
      configurationService,
      mockLimitAddressesMapper,
      mockRelayApi,
      limiter,
      mockSafeCallVerifier,
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    let nonce = faker.number.bigInt();
    mockSafeCallVerifier.verify.mockImplementation(({ safe }) =>
      Promise.resolve({ safe, nonce: nonce++ }),
    );
    mockSafeRepository.isSafe.mockResolvedValue(true);
    cacheService = new FakeCacheService();
    limit = faker.number.int({ min: 1, max: 5 });
    ttlSeconds = faker.number.int({ min: 1 });
    chainId = faker.string.numeric();
    relayArgs = {
      version: faker.system.semver(),
      chainId,
      to: fakeAddress(),
      data: faker.string.hexadecimal({ length: 64 }) as Hex,
      gasLimit: null,
    };
    configurationService = new FakeConfigurationService();
    configurationService.set('relay.limit', limit);
    configurationService.set('relay.ttlSeconds', ttlSeconds);
    configurationService.set(
      'relay.sponsorship.inProgressTtlSeconds',
      faker.number.int({ min: 1 }),
    );
    configurationService.set('relay.sponsorship.enabled', true);
    configurationService.set(
      'relay.sponsorship.chainCap',
      faker.number.int({ min: 100 }),
    );
    configurationService.set(
      'relay.sponsorship.chainCapWindowSeconds',
      faker.number.int({ min: 1 }),
    );
    configurationService.set(
      'relay.sponsorship.chainCapWarningPercent',
      faker.number.int({ min: 1, max: 100 }),
    );
  });

  it('reserves the address for the configured window', async () => {
    const target = createTarget();
    const address = fakeAddress();
    const hIncrementIfBelow = vi.spyOn(cacheService, 'hIncrementIfBelow');
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );

    await target.relay(relayArgs);

    expect(hIncrementIfBelow).toHaveBeenCalledWith(
      CacheRouter.getRelayCacheDir({ chainId, address }),
      limit,
      ttlSeconds,
    );
  });

  it('relays at most the limit when requests run concurrently', async () => {
    const target = createTarget();
    const address = fakeAddress();
    const attempts = limit + faker.number.int({ min: 5, max: 10 });
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );

    const results = await Promise.allSettled(
      Array.from({ length: attempts }, () => target.relay(relayArgs)),
    );

    expect(mockRelayApi.relay).toHaveBeenCalledTimes(limit);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(
      attempts - limit,
    );
    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: 0, limit });
  });

  it('does not count a relay the provider refused', async () => {
    const target = createTarget();
    const address = fakeAddress();
    const error = new DataSourceError(
      faker.lorem.sentence(),
      faker.number.int({ min: 400, max: 499 }),
    );
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockRelayApi.relay.mockRejectedValue(error);

    await expect(target.relay(relayArgs)).rejects.toThrow(error);

    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: limit, limit });
  });

  it('keeps counting a relay that may have been sent', async () => {
    const target = createTarget();
    const address = fakeAddress();
    // The relay API reports a timeout or a lost connection as a 503.
    const error = new DataSourceError(faker.lorem.sentence(), 503);
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockRelayApi.relay.mockRejectedValue(error);

    await expect(target.relay(relayArgs)).rejects.toThrow(error);

    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: limit - 1, limit });
  });

  it('neither counts nor relays a call the Safe did not authorize', async () => {
    const target = createTarget();
    const address = fakeAddress();
    const error = new RelaySimulationFailedError(undefined);
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockSafeCallVerifier.verify.mockRejectedValue(error);

    await expect(target.relay(relayArgs)).rejects.toThrow(error);

    expect(mockSafeCallVerifier.verify).toHaveBeenCalledWith({
      ...relayArgs,
      safe: address,
    });
    expect(mockRelayApi.relay).not.toHaveBeenCalled();
    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: limit, limit });
  });

  it('refuses an address at its limit without verifying the call', async () => {
    const target = createTarget();
    const address = fakeAddress();
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );
    for (let i = 0; i < limit; i++) {
      await target.relay(relayArgs);
    }
    mockSafeCallVerifier.verify.mockClear();

    await expect(target.relay(relayArgs)).rejects.toThrow(
      new RelayLimitReachedError(address, limit, limit),
    );

    expect(mockSafeCallVerifier.verify).not.toHaveBeenCalled();
  });

  it('relays a call that acts on no existing Safe without verifying it', async () => {
    const target = createTarget();
    const address = fakeAddress();
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: null,
      addresses: [address],
    });
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );

    await target.relay(relayArgs);

    expect(mockSafeCallVerifier.verify).not.toHaveBeenCalled();
    expect(mockRelayApi.relay).toHaveBeenCalledTimes(1);
  });

  it('refuses without relaying when sponsorship is disabled', async () => {
    configurationService.set('relay.sponsorship.enabled', false);
    const target = createTarget();
    const address = fakeAddress();
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });

    await expect(target.relay(relayArgs)).rejects.toThrow(
      new RelayLimitReachedError(address, 0, 0),
    );

    expect(mockSafeCallVerifier.verify).not.toHaveBeenCalled();
    expect(mockRelayApi.relay).not.toHaveBeenCalled();
    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: 0, limit });
    await expect(target.canRelay({ chainId, address })).resolves.toEqual({
      result: false,
      currentCount: 0,
      limit,
    });
  });

  it('refuses without relaying once the chain cap is reached', async () => {
    const chainCap = faker.number.int({ min: 1, max: 5 });
    configurationService.set('relay.sponsorship.chainCap', chainCap);
    const target = createTarget();
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );
    for (let i = 0; i < chainCap; i++) {
      const safe = fakeAddress();
      mockLimitAddressesMapper.resolveTarget.mockResolvedValueOnce({
        safe,
        addresses: [safe],
      });
      await target.relay(relayArgs);
    }
    mockRelayApi.relay.mockClear();
    mockSafeCallVerifier.verify.mockClear();
    const address = fakeAddress();
    mockLimitAddressesMapper.resolveTarget.mockResolvedValue({
      safe: address,
      addresses: [address],
    });

    await expect(target.relay(relayArgs)).rejects.toThrow(
      new RelayLimitReachedError(address, chainCap, chainCap),
    );

    expect(mockSafeCallVerifier.verify).not.toHaveBeenCalled();
    expect(mockRelayApi.relay).not.toHaveBeenCalled();
    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: 0, limit });
    await expect(target.canRelay({ chainId, address })).resolves.toEqual({
      result: false,
      currentCount: 0,
      limit,
    });
  });
});
