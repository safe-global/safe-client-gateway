// SPDX-License-Identifier: FSL-1.1-MIT
import { LogType } from '#/domain/common/entities/log-type.entity';
import type { ILoggingService } from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

/** The chain IDs Zerion lists, keyed by environment (`isTestnet`). */
export type ZerionChainIds = Map<boolean, Set<string>>;

/**
 * Decides which of {@link args.chains} are read from Zerion: the chain IDs
 * Zerion lists for each environment the chains span. Empty while
 * `features.zerion` is off; testnets are left out while
 * `features.zerionTestnets` is off.
 *
 * A failed lookup is logged and leaves that environment empty, so its chains
 * fall back to the Transaction Service.
 */
export async function getZerionChainIds(args: {
  chains: ReadonlyArray<Pick<Chain, 'isTestnet'>>;
  zerionEnabled: boolean;
  zerionTestnetsEnabled: boolean;
  zerionRepository: IZerionRepository;
  loggingService: ILoggingService;
  /** The caller, logged as `source`. */
  source: string;
}): Promise<ZerionChainIds> {
  const chainIds: ZerionChainIds = new Map();
  if (!args.zerionEnabled) {
    return chainIds;
  }
  const environments = new Set(
    args.chains
      .filter((chain) => args.zerionTestnetsEnabled || !chain.isTestnet)
      .map((chain) => chain.isTestnet),
  );
  await Promise.all(
    [...environments].map(async (isTestnet) => {
      try {
        const mapping =
          await args.zerionRepository.getChainIdToNetworkMapping(isTestnet);
        chainIds.set(isTestnet, new Set(Object.keys(mapping)));
      } catch (error) {
        args.loggingService.warn({
          type: LogType.ZerionChainListError,
          source: args.source,
          event: 'Zerion chain lookup failed',
          isTestnet,
          detail: asError(error).message,
        });
      }
    }),
  );
  return chainIds;
}

/** Whether {@link chain} is read from Zerion, per {@link zerionChainIds}. */
export function isZerionChain(
  zerionChainIds: ZerionChainIds,
  chain: Pick<Chain, 'chainId' | 'isTestnet'>,
): boolean {
  return zerionChainIds.get(chain.isTestnet)?.has(chain.chainId) ?? false;
}
