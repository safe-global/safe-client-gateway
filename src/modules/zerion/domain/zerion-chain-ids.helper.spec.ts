// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { MockedObject } from 'vitest';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';
import {
  fetchZerionChainIds,
  getZerionChainIds,
} from '#/modules/zerion/domain/zerion-chain-ids.helper';

const zerionRepository = {
  getChainIdToNetworkMapping: vi.fn(),
} as MockedObject<IZerionRepository>;
const loggingService = { warn: vi.fn() } as MockedObject<ILoggingService>;

describe('Zerion chain IDs', () => {
  const isTestnet = faker.datatype.boolean();
  const source = faker.word.noun();

  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('lists the chain IDs Zerion supports', async () => {
    const chainIds = faker.helpers.uniqueArray(() => faker.string.numeric(), 2);
    zerionRepository.getChainIdToNetworkMapping.mockResolvedValue(
      Object.fromEntries(chainIds.map((id) => [id, faker.word.noun()])),
    );

    await expect(
      fetchZerionChainIds({ zerionRepository, isTestnet }),
    ).resolves.toStrictEqual(new Set(chainIds));
    expect(
      zerionRepository.getChainIdToNetworkMapping,
    ).toHaveBeenCalledExactlyOnceWith(isTestnet);
  });

  it('throws when Zerion cannot list its chains', async () => {
    const error = new Error('Zerion unavailable');
    zerionRepository.getChainIdToNetworkMapping.mockRejectedValue(error);

    await expect(
      fetchZerionChainIds({ zerionRepository, isTestnet }),
    ).rejects.toThrow(error);
  });

  it('falls back to no chains, logging the error name without its message', async () => {
    zerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new TypeError(`Zerion key ${faker.string.alphanumeric(16)} refused`),
    );

    const chainIds = await getZerionChainIds({
      zerionRepository,
      loggingService,
      isTestnet,
      source,
    });

    expect(chainIds.size).toBe(0);
    expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.ZerionChainListError,
      source,
      event: 'Zerion chain lookup failed',
      isTestnet,
      errorName: 'TypeError',
      statusCode: undefined,
    });
  });

  it('logs the status code of an upstream error, without its message', async () => {
    const statusCode = faker.helpers.arrayElement([401, 429, 503]);
    zerionRepository.getChainIdToNetworkMapping.mockRejectedValue(
      new DataSourceError(`Zerion said ${faker.lorem.sentence()}`, statusCode),
    );

    await getZerionChainIds({
      zerionRepository,
      loggingService,
      isTestnet,
      source,
    });

    expect(loggingService.warn).toHaveBeenCalledExactlyOnceWith({
      type: LogType.ZerionChainListError,
      source,
      event: 'Zerion chain lookup failed',
      isTestnet,
      errorName: 'Error',
      statusCode,
    });
  });
});
