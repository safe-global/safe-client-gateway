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
import type { BalancesService } from '#/modules/balances/routes/balances.service';
import type { NoFeeCampaignConfiguration } from '#/modules/relay/domain/entities/relay.configuration';
import { RelayLimitReachedError } from '#/modules/relay/domain/errors/relay-limit-reached.error';
import type { LimitAddressesMapper } from '#/modules/relay/domain/limit-addresses.mapper';
import { NoFeeCampaignRelayer } from '#/modules/relay/domain/relayers/no-fee-campaign.relayer';
import { SponsoredRelayLimiter } from '#/modules/relay/domain/sponsored-relay-limiter.service';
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
  getLimitAddresses: vi.fn(),
} as unknown as MockedObject<LimitAddressesMapper>;

const mockBalancesService = {
  getTokenBalance: vi.fn(),
} as unknown as MockedObject<BalancesService>;

function fakeAddress(): Address {
  return getAddress(faker.finance.ethereumAddress());
}

describe('NoFeeCampaignRelayer', () => {
  let configurationService: FakeConfigurationService;
  let cacheService: FakeCacheService;
  let limit: number;
  let chainId: string;
  let relayArgs: {
    version: string;
    chainId: string;
    to: Address;
    data: Hex;
    gasLimit: bigint | null;
  };

  function createTarget(): NoFeeCampaignRelayer {
    const limiter = new SponsoredRelayLimiter(
      cacheService,
      mockLoggingService,
      configurationService,
    );
    return new NoFeeCampaignRelayer(
      mockLoggingService,
      configurationService,
      mockLimitAddressesMapper,
      mockRelayApi,
      mockBalancesService,
      limiter,
    );
  }

  beforeEach(() => {
    cacheService = new FakeCacheService();
    limit = faker.number.int({ min: 1, max: 5 });
    chainId = faker.number.int({ min: 1, max: 1_000_000 }).toString();
    relayArgs = {
      version: faker.system.semver(),
      chainId,
      to: fakeAddress(),
      data: faker.string.hexadecimal({ length: 64 }) as Hex,
      gasLimit: null,
    };
    const nowSeconds = Date.now() / 1_000;
    configurationService = new FakeConfigurationService();
    configurationService.set('relay.noFeeCampaign', {
      [Number(chainId)]: {
        startsAtTimeStamp: nowSeconds - faker.number.int({ min: 60 }),
        endsAtTimeStamp: nowSeconds + faker.number.int({ min: 60 }),
        maxGasLimit: faker.number.int({ min: 1 }),
        safeTokenAddress: fakeAddress(),
        // Without a balance the token balance is 0, which this rule covers.
        relayRules: [
          {
            balanceMin: BigInt(0),
            balanceMax: BigInt(faker.number.int({ min: 1 })),
            limit,
          },
        ],
      },
    });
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
    mockBalancesService.getTokenBalance.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reserves the address until the campaign ends', async () => {
    const nowSeconds = Math.floor(Date.now() / 1_000);
    const secondsUntilEnd = faker.number.int({ min: 60, max: 1_000_000 });
    vi.useFakeTimers({ now: nowSeconds * 1_000, toFake: ['Date'] });
    const campaign =
      configurationService.getOrThrow<NoFeeCampaignConfiguration>(
        'relay.noFeeCampaign',
      )[Number(chainId)];
    configurationService.set('relay.noFeeCampaign', {
      [Number(chainId)]: {
        ...campaign,
        endsAtTimeStamp: nowSeconds + secondsUntilEnd,
      },
    });
    const target = createTarget();
    const address = fakeAddress();
    const hIncrementIfBelow = vi.spyOn(cacheService, 'hIncrementIfBelow');
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);
    mockRelayApi.relay.mockResolvedValue(
      rawify({ taskId: faker.string.uuid() }),
    );

    await target.relay(relayArgs);

    expect(hIncrementIfBelow).toHaveBeenCalledWith(
      CacheRouter.getRelayCacheDir({ chainId, address }),
      limit,
      secondsUntilEnd,
    );
  });

  it('relays at most the campaign limit when requests run concurrently', async () => {
    const target = createTarget();
    const address = fakeAddress();
    const attempts = limit + faker.number.int({ min: 5, max: 10 });
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);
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
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);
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
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);
    mockRelayApi.relay.mockRejectedValue(error);

    await expect(target.relay(relayArgs)).rejects.toThrow(error);

    await expect(
      target.getRelaysRemaining({ chainId, address }),
    ).resolves.toEqual({ remaining: limit - 1, limit });
  });

  it('refuses without relaying when sponsorship is disabled', async () => {
    configurationService.set('relay.sponsorship.enabled', false);
    const target = createTarget();
    const address = fakeAddress();
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);

    await expect(target.relay(relayArgs)).rejects.toThrow(
      new RelayLimitReachedError(address, 0, 0),
    );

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
      mockLimitAddressesMapper.getLimitAddresses.mockResolvedValueOnce([
        fakeAddress(),
      ]);
      await target.relay(relayArgs);
    }
    mockRelayApi.relay.mockClear();
    const address = fakeAddress();
    mockLimitAddressesMapper.getLimitAddresses.mockResolvedValue([address]);

    await expect(target.relay(relayArgs)).rejects.toThrow(
      new RelayLimitReachedError(address, chainCap, chainCap),
    );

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
