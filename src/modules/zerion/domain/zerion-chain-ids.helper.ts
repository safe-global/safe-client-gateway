// SPDX-License-Identifier: FSL-1.1-MIT
import { LogType } from '#/domain/common/entities/log-type.entity';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

/**
 * The chains Zerion supports in one environment.
 *
 * @throws when Zerion cannot list them
 */
export async function fetchZerionChainIds(args: {
  zerionRepository: IZerionRepository;
  isTestnet: boolean;
}): Promise<Set<string>> {
  const mapping = await args.zerionRepository.getChainIdToNetworkMapping(
    args.isTestnet,
  );
  return new Set(Object.keys(mapping));
}

/**
 * The chains Zerion supports in one environment. A failed lookup is logged
 * and gives no chains, so every Safe there is read from the Transaction
 * Service instead.
 *
 * @param args.source - The caller, for the log
 */
export async function getZerionChainIds(args: {
  zerionRepository: IZerionRepository;
  loggingService: ILoggingService;
  isTestnet: boolean;
  source: string;
}): Promise<Set<string>> {
  try {
    return await fetchZerionChainIds(args);
  } catch (error) {
    // The name only: a message can hold upstream detail.
    args.loggingService.warn({
      type: LogType.ZerionChainListError,
      source: args.source,
      event: 'Zerion chain lookup failed',
      isTestnet: args.isTestnet,
      errorName: asError(error).name,
      statusCode: error instanceof DataSourceError ? error.code : undefined,
    });
    return new Set();
  }
}
