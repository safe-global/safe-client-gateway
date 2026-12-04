// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';
import type { MonthEndHolding } from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';

/** Per chain ID, the asset ID of each bridged token address. */
const BridgedAssetsSchema = z.record(
  z.string(),
  z.record(z.string(), AddressSchema),
);

/** The native token of every network whose native currency is ETH. */
const NATIVE_ETH = 'ETH';

/**
 * Which holdings are one asset in the by-asset view. The bridged tokens come
 * from config, not from the stored rows, so the list grows without a
 * migration.
 */
@Injectable()
export class AssetGroups {
  private readonly assetByToken: Map<string, string>;

  constructor(
    @Inject(IConfigurationService) configurationService: IConfigurationService,
  ) {
    const bridgedAssets = BridgedAssetsSchema.parse(
      configurationService.getOrThrow('reports.bridgedAssets'),
    );
    this.assetByToken = new Map(
      Object.entries(bridgedAssets).flatMap(([chainId, tokens]) =>
        Object.entries(tokens).map(([assetId, address]) => [
          getChainAddressKey({ chainId, address }),
          assetId,
        ]),
      ),
    );
  }

  /**
   * A shared ID for a token known on several networks, else the token on its
   * own network.
   */
  public getAssetId(
    holding: Pick<MonthEndHolding, 'chainId' | 'tokenAddress' | 'symbol'>,
  ): string {
    if (holding.tokenAddress === null) {
      return holding.symbol === NATIVE_ETH
        ? NATIVE_ETH
        : `${holding.chainId}:native`;
    }
    const tokenKey = getChainAddressKey({
      chainId: holding.chainId,
      address: holding.tokenAddress,
    });
    return this.assetByToken.get(tokenKey) ?? tokenKey;
  }
}
