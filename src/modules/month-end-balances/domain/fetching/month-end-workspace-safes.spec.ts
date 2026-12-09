// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import {
  chainBuilder,
  chainIdBuilder,
  otherChainIdBuilder,
} from '#/modules/chains/domain/entities/__tests__/chain.builder';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { MonthEndWorkspaceSafes } from '#/modules/month-end-balances/domain/fetching/month-end-workspace-safes';
import type { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import { spaceSettingsBuilder } from '#/modules/spaces/domain/entities/__tests__/space-settings.builder';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';

const spacesRepository = {
  findSettingsById: vi.fn(),
} as MockedObject<ISpacesRepository>;
const spaceSafesRepository = {
  findBySpaceId: vi.fn(),
} as MockedObject<ISpaceSafesRepository>;
const addressBookItemsRepository = {
  findAllBySpaceId: vi.fn(),
} as MockedObject<IAddressBookItemsRepository>;
const chainsRepository = {
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('MonthEndWorkspaceSafes', () => {
  const spaceId = faker.number.int({ min: 1 });
  const listedChainId = chainIdBuilder();
  const otherChainId = otherChainIdBuilder(listedChainId);
  let workspaceSafes: MonthEndWorkspaceSafes;

  function safeOn(chainId: Chain['chainId']) {
    return { chainId, address: getAddress(faker.finance.ethereumAddress()) };
  }

  function chainOn(chainId: Chain['chainId'], isTestnet: boolean): Chain {
    return chainBuilder()
      .with('chainId', chainId)
      .with('isTestnet', isTestnet)
      .build();
  }

  /** The config service lists the first chain; the other one fails with `error`. */
  function listOnly(chain: Chain, error: Error): void {
    chainsRepository.getChain.mockImplementation((chainId) =>
      chainId === chain.chainId
        ? Promise.resolve(chain)
        : Promise.reject(error),
    );
  }

  beforeEach(() => {
    vi.resetAllMocks();
    workspaceSafes = new MonthEndWorkspaceSafes(
      spacesRepository,
      spaceSafesRepository,
      addressBookItemsRepository,
      chainsRepository,
      loggingService,
    );
    spacesRepository.findSettingsById.mockResolvedValue(
      spaceSettingsBuilder().build(),
    );
    addressBookItemsRepository.findAllBySpaceId.mockResolvedValue([]);
  });

  it('leaves out a Safe on a chain the config service does not list', async () => {
    const listed = safeOn(listedChainId);
    spaceSafesRepository.findBySpaceId.mockResolvedValue([
      listed,
      safeOn(otherChainId),
    ]);
    listOnly(
      chainOn(listedChainId, false),
      new DataSourceError(faker.lorem.sentence(), 404),
    );

    const { safes } = await workspaceSafes.find(spaceId);

    expect(safes).toEqual([expect.objectContaining(listed)]);
    expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.MonthEndChainNotFound,
      source: MonthEndWorkspaceSafes.name,
      event: 'Chain not found, its Safes are left out',
      chainId: otherChainId,
    });
  });

  it('leaves out a Safe on a testnet', async () => {
    const onMainnet = safeOn(listedChainId);
    spaceSafesRepository.findBySpaceId.mockResolvedValue([
      onMainnet,
      safeOn(otherChainId),
    ]);
    chainsRepository.getChain.mockImplementation((chainId) =>
      Promise.resolve(chainOn(chainId, chainId === otherChainId)),
    );

    const { safes } = await workspaceSafes.find(spaceId);

    expect(safes).toEqual([expect.objectContaining(onMainnet)]);
    expect(loggingService.warn).not.toHaveBeenCalled();
  });

  it('fails when a chain cannot be read for another reason', async () => {
    spaceSafesRepository.findBySpaceId.mockResolvedValue([
      safeOn(listedChainId),
      safeOn(otherChainId),
    ]);
    const error = new DataSourceError(
      faker.lorem.sentence(),
      faker.helpers.arrayElement([400, 429, 500, 502, 503]),
    );
    listOnly(chainOn(listedChainId, false), error);

    await expect(workspaceSafes.find(spaceId)).rejects.toBe(error);
  });
});
