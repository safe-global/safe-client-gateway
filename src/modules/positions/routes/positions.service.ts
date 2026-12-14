// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { groupBy } from 'lodash';
import type { Address } from 'viem';
import type { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { getNumberString } from '#/domain/common/utils/utils';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { NativeCurrency } from '#/modules/chains/domain/entities/native.currency.entity';
import type {
  ApplicationMetadataSchema,
  Position as DomainPosition,
} from '#/modules/positions/domain/entities/position.entity';
import { IPositionsRepository } from '#/modules/positions/domain/positions.repository.interface';
import type { Position } from '#/modules/positions/routes/entities/position.entity';
import type { PositionGroup } from '#/modules/positions/routes/entities/position-group.entity';
import type { Protocol } from '#/modules/positions/routes/entities/protocol.entity';
import { NULL_ADDRESS } from '#/routes/common/constants';

interface PositionEntry extends Position {
  protocol?: string;
  name: string;
  application_metadata?: z.infer<typeof ApplicationMetadataSchema>;
}

@Injectable()
export class PositionsService {
  /** The dust threshold in each supported currency, by upper-case code. */
  private readonly dustThresholds: Record<string, number>;

  constructor(
    @Inject(IPositionsRepository)
    private readonly positionsRepository: IPositionsRepository,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
  ) {
    this.dustThresholds = this.configurationService.getOrThrow<
      Record<string, number>
    >('positions.filters.dustThresholds');
  }

  async getPositions(args: {
    chainId: string;
    safeAddress: Address;
    fiatCode: string;
    refresh?: boolean;
    sync?: boolean;
  }): Promise<Array<Protocol>> {
    const { chainId, refresh, sync } = args;
    const chain = await this.chainsRepository.getChain(chainId);
    const refreshKey = refresh ? Date.now().toString() : '';
    const domainPositions = await this.positionsRepository.getPositions({
      ...args,
      chain,
      refresh: refreshKey,
      sync,
    });
    // After the fetch, which rejects an unsupported currency with a 400.
    const dustThreshold = this.dustThresholds[args.fiatCode.toUpperCase()];
    if (dustThreshold === undefined) {
      throw new Error(`No dust threshold for currency ${args.fiatCode}`);
    }
    const positions = domainPositions.map((position) =>
      this._mapPosition(position, chain.nativeCurrency),
    );

    const protocolGroups = this._groupByProtocol(positions);

    return Object.entries(protocolGroups)
      .map(([protocol, positions]) =>
        this._mapProtocol(protocol, positions, dustThreshold),
      )
      .filter((protocol): protocol is Protocol => protocol !== null);
  }

  private _groupByProtocol(
    positions: Array<PositionEntry>,
  ): Record<string, Array<PositionEntry>> {
    return groupBy(positions, (position) => position.protocol ?? 'unknown');
  }

  private _mapProtocol(
    protocol: string,
    positions: Array<PositionEntry>,
    dustThreshold: number,
  ): Protocol | null {
    const filteredPositions = positions.filter(
      (position) =>
        !this._isDust(position, dustThreshold) &&
        position.application_metadata != null,
    );

    if (!filteredPositions.length) {
      return null;
    }

    const nameGroups = this._groupByName(filteredPositions);
    const positionGroups = Object.entries(nameGroups).map(([name, group]) =>
      this._mapPositionGroup(name, group),
    );
    // Calculate fiat total from all individual positions
    const fiatTotal = filteredPositions.reduce((sum, position) => {
      const fiatBalance = Number(position.fiatBalance) || 0;
      return sum + fiatBalance;
    }, 0);
    return {
      protocol,
      // application_metadata is guaranteed non-null by the filter above
      protocol_metadata: filteredPositions[0]
        .application_metadata as NonNullable<
        PositionEntry['application_metadata']
      >,
      fiatTotal: getNumberString(fiatTotal),
      items: positionGroups,
    };
  }

  private _groupByName(
    positions: Array<PositionEntry>,
  ): Record<string, Array<PositionEntry>> {
    return groupBy(positions, (position) => position.name);
  }

  private _mapPositionGroup(
    name: string,
    positions: Array<PositionEntry>,
  ): PositionGroup {
    const items = positions.map((position) => ({
      position_type: position.position_type,
      tokenInfo: position.tokenInfo,
      balance: position.balance,
      fiatBalance: position.fiatBalance,
      fiatBalance24hChange: position.fiatBalance24hChange,
      fiatConversion: position.fiatConversion,
    }));
    return { name, items };
  }

  private _mapPosition(
    position: DomainPosition,
    nativeCurrency: NativeCurrency,
  ): PositionEntry {
    const tokenAddress = position.tokenAddress;
    const tokenType = tokenAddress === null ? 'NATIVE_TOKEN' : 'ERC20';

    const tokenMetaData =
      tokenAddress === null
        ? {
            decimals: nativeCurrency.decimals,
            symbol: nativeCurrency.symbol,
            name: nativeCurrency.name,
            logoUri: nativeCurrency.logoUri,
          }
        : {
            decimals: position.token.decimals,
            symbol: position.token.symbol,
            name: position.token.name,
            logoUri: position.token.logoUri,
          };

    return {
      tokenInfo: {
        type: tokenType,
        address: tokenAddress ?? NULL_ADDRESS,
        ...tokenMetaData,
      },
      balance: position.balance,
      fiatBalance: position.fiatBalance ?? '0',
      fiatBalance24hChange: position.fiatBalance24hChange,
      fiatConversion: position.fiatConversion ?? '0',
      protocol: position.protocol ?? undefined,
      name: position.name,
      position_type: position.position_type,
      application_metadata: position.application_metadata ?? undefined,
    };
  }

  private _isDust(position: PositionEntry, dustThreshold: number): boolean {
    const fiatBalance = Number(position.fiatBalance);
    return Number.isNaN(fiatBalance) || Math.abs(fiatBalance) < dustThreshold;
  }
}
