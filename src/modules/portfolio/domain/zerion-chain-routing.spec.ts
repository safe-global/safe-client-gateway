// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import {
  getZerionChainIds,
  isZerionChain,
} from '#/modules/portfolio/domain/zerion-chain-routing';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

const mockZerionRepository = {
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>;

const mockLoggingService = {
  debug: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
} as MockedObject<ILoggingService>;

const [mainnetChainId, testnetChainId, unlistedChainId] =
  faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 9 } }),
    3,
  );
const networkName = (): string =>
  faker.string.alpha({ length: 12, casing: 'lower' });

const buildChain = (chainId: string, isTestnet: boolean): Chain =>
  chainBuilder().with('chainId', chainId).with('isTestnet', isTestnet).build();

const mainnet = buildChain(mainnetChainId, false);
const testnet = buildChain(testnetChainId, true);
const unlisted = buildChain(unlistedChainId, false);
const source = faker.word.noun();

describe('getZerionChainIds', () => {
  beforeEach(() => {
    mockZerionRepository.getChainIdToNetworkMapping.mockImplementation(
      (isTestnet) =>
        Promise.resolve(
          isTestnet
            ? { [testnetChainId]: networkName() }
            : { [mainnetChainId]: networkName() },
        ),
    );
  });

  const route = (flags: {
    zerionEnabled: boolean;
    zerionTestnetsEnabled: boolean;
  }): ReturnType<typeof getZerionChainIds> =>
    getZerionChainIds({
      chains: [mainnet, testnet, unlisted],
      ...flags,
      zerionRepository: mockZerionRepository,
      loggingService: mockLoggingService,
      source,
    });

  it('routes the chains Zerion lists, per environment', async () => {
    const { chainIds, failedEnvironments } = await route({
      zerionEnabled: true,
      zerionTestnetsEnabled: true,
    });

    expect(isZerionChain(chainIds, mainnet)).toBe(true);
    expect(isZerionChain(chainIds, testnet)).toBe(true);
    expect(isZerionChain(chainIds, unlisted)).toBe(false);
    expect(failedEnvironments).toStrictEqual(new Set());
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).toHaveBeenCalledTimes(2);
  });

  it('leaves testnets out while Zerion testnets are disabled', async () => {
    const { chainIds } = await route({
      zerionEnabled: true,
      zerionTestnetsEnabled: false,
    });

    expect(isZerionChain(chainIds, mainnet)).toBe(true);
    expect(isZerionChain(chainIds, testnet)).toBe(false);
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('routes nothing while Zerion is disabled', async () => {
    const { chainIds, failedEnvironments } = await route({
      zerionEnabled: false,
      zerionTestnetsEnabled: true,
    });

    expect(chainIds.size).toBe(0);
    expect(failedEnvironments.size).toBe(0);
    expect(
      mockZerionRepository.getChainIdToNetworkMapping,
    ).not.toHaveBeenCalled();
  });

  it('logs a failed lookup, leaves that environment empty and reports it as failed', async () => {
    const detail = faker.lorem.sentence();
    mockZerionRepository.getChainIdToNetworkMapping.mockImplementation(
      (isTestnet) =>
        isTestnet
          ? Promise.reject(new Error(detail))
          : Promise.resolve({ [mainnetChainId]: networkName() }),
    );

    const { chainIds, failedEnvironments } = await route({
      zerionEnabled: true,
      zerionTestnetsEnabled: true,
    });

    expect(isZerionChain(chainIds, mainnet)).toBe(true);
    expect(isZerionChain(chainIds, testnet)).toBe(false);
    expect(failedEnvironments).toStrictEqual(new Set([true]));
    expect(mockLoggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.ZerionChainListError,
      source,
      event: 'Zerion chain lookup failed',
      isTestnet: true,
      detail,
    });
  });
});
