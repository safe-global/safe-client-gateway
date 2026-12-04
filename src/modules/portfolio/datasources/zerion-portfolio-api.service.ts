// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import { get, groupBy } from 'lodash';
import type { Address } from 'viem';
import { getAddress, isAddress } from 'viem';
import { ZodError } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  CacheService,
  ICacheService,
} from '#/datasources/cache/cache.service.interface';
import { HttpErrorFactory } from '#/datasources/errors/http-error-factory';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import {
  INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { getNumberString } from '#/domain/common/utils/utils';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { ILoggingService, LoggingService } from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { ZerionBalance } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import { ZerionBalancesSchema } from '#/modules/balances/datasources/entities/zerion-balance.entity';
import {
  getZerionHeaders,
  normalizeZerionBalances,
} from '#/modules/balances/datasources/zerion-api.helpers';
import type { AppBalance } from '#/modules/portfolio/domain/entities/app-balance.entity';
import type {
  AppPosition,
  AppPositionGroup,
} from '#/modules/portfolio/domain/entities/app-position.entity';
import type { Portfolio } from '#/modules/portfolio/domain/entities/portfolio.entity';
import type { TokenBalance } from '#/modules/portfolio/domain/entities/token-balance.entity';
import { IPortfolioApi } from '#/modules/portfolio/interfaces/portfolio-api.interface';
import { ZerionChainMappingService } from '#/modules/zerion/datasources/zerion-chain-mapping.service';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

/**
 * Zerion portfolio API integration.
 * Maps Zerion (external IN) API responses to domain (internal) portfolio structure.
 * Zerion returns an unfiltered and unordered list of wallet positions (tokens) and complex positions (positions).
 * This service transforms them into:
 *
 * Portfolio
 *   ├── tokenBalances: TokenBalance[]
 *   └── positionBalances: AppBalance[]
 *       └── AppBalance
 *           ├── appInfo
 *           ├── balanceFiat
 *           └── groups: AppPositionGroup[]
 *               └── AppPositionGroup
 *                   ├── name
 *                   └── items: AppPosition[]
 */
@Injectable()
export class ZerionPortfolioApi implements IPortfolioApi {
  private readonly apiKey: string | undefined;
  private readonly baseUri: string;
  private readonly fiatCodes: Array<string>;
  private readonly testnetsEnabled: boolean;

  constructor(
    @Inject(NetworkService) private readonly networkService: INetworkService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly httpErrorFactory: HttpErrorFactory,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(CacheService) readonly _cacheService: ICacheService,
    private readonly zerionChainMappingService: ZerionChainMappingService,
  ) {
    this.apiKey = this.configurationService.get<string>(
      'balances.providers.zerion.assetsApiKey',
    );
    this.baseUri = this.configurationService.getOrThrow<string>(
      'balances.providers.zerion.baseUri',
    );
    this.fiatCodes = this.configurationService.getOrThrow<Array<string>>(
      'balances.providers.zerion.currencies',
    );
    this.testnetsEnabled = this.configurationService.getOrThrow<boolean>(
      'features.zerionTestnets',
    );
  }

  public async getPortfolio(args: {
    address: Address;
    fiatCode: string;
    chainIds?: Array<string>;
    isTestnet?: boolean;
    sync?: boolean;
  }): Promise<Raw<Portfolio>> {
    if (!this.fiatCodes.includes(args.fiatCode.toUpperCase())) {
      throw new DataSourceError(
        `Unsupported currency code: ${args.fiatCode}`,
        400,
      );
    }

    const isTestnet = args.isTestnet ?? false;
    // Zerion prices no testnet asset, so an empty portfolio lets the caller
    // fall back instead of serving a zero-valued one.
    const positions =
      isTestnet && !this.testnetsEnabled
        ? []
        : await this._fetchPositions(args);
    return await this._buildPortfolio(positions, isTestnet);
  }

  /**
   * Fetches positions from Zerion API.
   *
   * @param {{ address: Address; fiatCode: string; isTestnet?: boolean }} args - Fetch parameters
   * @returns {Promise<Array<ZerionBalance>>} Promise that resolves to Zerion balance positions
   */
  private async _fetchPositions(args: {
    address: Address;
    fiatCode: string;
    isTestnet?: boolean;
    sync?: boolean;
  }): Promise<Array<ZerionBalance>> {
    try {
      // Trailing slash is required: without it Zerion answers with a 301.
      const url = `${this.baseUri}/v1/wallets/${args.address}/positions/`;
      const params: Record<string, string> = {
        currency: args.fiatCode.toLowerCase(),
        sort: 'value',
        'filter[positions]': 'no_filter',
        // Zerion's default, sent explicitly. `trusted` does not change it, so
        // both values share one call and one cache entry.
        'filter[trash]': 'only_non_trash',
      };

      if (args.sync) {
        params.sync = 'true';
      }

      const networkRequest = {
        headers: getZerionHeaders(this.apiKey, args.isTestnet ?? false),
        params,
      };

      const response = await this.networkService
        .get({
          url,
          networkRequest,
        })
        .then(({ data }) => ZerionBalancesSchema.parse(data));

      return normalizeZerionBalances(response.data);
    } catch (error) {
      this._logPortfolioRequestError({ ...args, error });

      if (error instanceof ZodError) {
        throw error;
      }
      throw this.httpErrorFactory.from(error);
    }
  }

  private _logPortfolioRequestError(args: {
    address: Address;
    fiatCode: string;
    isTestnet?: boolean;
    sync?: boolean;
    error: unknown;
  }): void {
    this.loggingService.error({
      type: LogType.PortfolioRequestError,
      source: 'ZerionPortfolioApi',
      event: 'Portfolio request failed',
      safeAddress: args.address,
      fiatCode: args.fiatCode,
      sync: Boolean(args.sync),
      isTestnet: Boolean(args.isTestnet),
      request_status:
        args.error instanceof NetworkResponseError
          ? args.error.response.status
          : undefined,
      detail:
        args.error instanceof NetworkResponseError
          ? String(
              get(args.error.data, 'errors[0].detail') ??
                get(args.error.data, 'errors[0].title') ??
                args.error.response.statusText,
            )
          : asError(args.error).message,
    });
  }

  /**
   * Maps Zerion positions to domain portfolio.
   *
   * @param {Array<ZerionBalance>} positions - Zerion balance positions
   * @param {boolean} isTestnet - Whether this is a testnet request
   * @returns {Promise<Raw<Portfolio>>} Promise that resolves to raw portfolio data
   */
  private async _buildPortfolio(
    positions: Array<ZerionBalance>,
    isTestnet: boolean,
  ): Promise<Raw<Portfolio>> {
    const displayablePositions = positions.filter(
      (p) => p.attributes.flags.displayable,
    );

    const walletPositions = displayablePositions.filter(
      (p) => p.attributes.position_type === 'wallet',
    );
    const appPositions = displayablePositions.filter(
      (p) => p.attributes.position_type !== 'wallet',
    );

    const [tokenBalances, appBalances] = await Promise.all([
      this._buildTokenBalances(walletPositions, isTestnet),
      this._buildAppBalances(appPositions, isTestnet),
    ]);

    const totalBalanceFiat = getNumberString(
      this._calculateTotalBalance(displayablePositions),
    );
    const totalTokenBalanceFiat = getNumberString(
      this._calculateTotalBalance(walletPositions),
    );
    const totalPositionsBalanceFiat = getNumberString(
      this._calculateTotalBalance(appPositions),
    );

    return rawify({
      totalBalanceFiat,
      totalTokenBalanceFiat,
      totalPositionsBalanceFiat,
      tokenBalances,
      positionBalances: appBalances,
    });
  }

  /**
   * Maps Zerion wallet positions to domain TokenBalance entities.
   *
   * @param {Array<ZerionBalance>} positions - Zerion wallet positions
   * @param {boolean} isTestnet - Whether this is a testnet request
   * @returns {Promise<Array<TokenBalance>>} Promise that resolves to token balance entities
   */
  private async _buildTokenBalances(
    positions: Array<ZerionBalance>,
    isTestnet: boolean,
  ): Promise<Array<TokenBalance>> {
    const tokenBalances = await Promise.all(
      positions.map(async (position): Promise<TokenBalance | null> => {
        const networkName = position.relationships?.chain?.data?.id;
        if (!networkName) {
          return null;
        }

        const chainId = await this._mapNetworkToChainId(networkName, isTestnet);
        if (!chainId) {
          return null;
        }

        const impl = position.attributes.fungible_info.implementations.find(
          (i) => i.chain_id === networkName,
        );
        if (!impl) {
          return null;
        }

        if (impl.address !== null && !isAddress(impl.address)) {
          return null;
        }

        const address = impl.address ? getAddress(impl.address) : null;

        return {
          tokenInfo: {
            address,
            decimals: impl.decimals,
            symbol:
              position.attributes.fungible_info.symbol ??
              position.attributes.name,
            name:
              position.attributes.fungible_info.name ??
              position.attributes.name,
            logoUri: position.attributes.fungible_info.icon?.url ?? '',
            chainId,
            trusted: !(position.attributes.flags.is_trash ?? false),
            type:
              address === null ||
              address === '0x0000000000000000000000000000000000000000'
                ? 'NATIVE_TOKEN'
                : 'ERC20',
            fungibleId: position.relationships?.fungible?.data.id ?? null,
          },
          balance: position.attributes.quantity.int,
          balanceFiat:
            position.attributes.value !== null
              ? getNumberString(position.attributes.value)
              : undefined,
          price:
            position.attributes.price !== null
              ? getNumberString(position.attributes.price)
              : undefined,
          priceChangePercentage1d:
            position.attributes.changes?.percent_1d !== null &&
            position.attributes.changes?.percent_1d !== undefined
              ? getNumberString(position.attributes.changes.percent_1d)
              : undefined,
        };
      }),
    );

    return tokenBalances.filter(
      (token): token is TokenBalance => token !== null,
    );
  }

  /**
   * Maps Zerion app positions to domain AppBalance entities, grouped by app and group_id.
   *
   * @param {Array<ZerionBalance>} positions - Zerion app positions
   * @param {boolean} isTestnet - Whether this is a testnet request
   * @returns {Promise<Array<AppBalance>>} Promise that resolves to app balance entities
   */
  private _buildAppBalances(
    positions: Array<ZerionBalance>,
    isTestnet: boolean,
  ): Promise<Array<AppBalance>> {
    const groupedByApp = new Map<string, Array<ZerionBalance>>();

    for (const position of positions) {
      const appName =
        position.attributes.application_metadata?.name ??
        position.attributes.protocol ??
        'Unknown';
      if (!groupedByApp.has(appName)) {
        groupedByApp.set(appName, []);
      }
      groupedByApp.get(appName)?.push(position);
    }

    return Promise.all(
      Array.from(groupedByApp.entries()).map(
        async ([appName, appPositions]): Promise<AppBalance> => {
          const appMetadata = appPositions[0].attributes.application_metadata;

          const positions = await this._buildAppPositions(
            appPositions,
            isTestnet,
          );

          const groups = this.groupPositions(positions);

          return {
            appInfo: {
              name: appName,
              logoUrl: appMetadata?.icon?.url ?? undefined,
              url: appMetadata?.url ?? undefined,
            },
            balanceFiat: getNumberString(
              this._calculatePositionsBalance(appPositions),
            ),
            groups,
          };
        },
      ),
    );
  }

  /**
   * Groups positions by group_id, using name as fallback.
   * Group name is taken from the first position's name field.
   *
   * @param {Array<AppPosition>} positions - Positions to group
   * @returns {Array<AppPositionGroup>} Grouped positions
   */
  private groupPositions(
    positions: Array<AppPosition>,
  ): Array<AppPositionGroup> {
    const grouped = groupBy(positions, (position) => {
      return position.groupId ?? position.name;
    });

    return Object.values(grouped).map((items) => {
      const groupName = items[0]?.name ?? 'Unknown';
      return {
        name: groupName,
        items,
      };
    });
  }

  /**
   * Maps Zerion positions to domain AppPosition entities.
   *
   * @param {Array<ZerionBalance>} positions - Zerion balance positions
   * @param {boolean} isTestnet - Whether this is a testnet request
   * @returns {Promise<Array<AppPosition>>} Promise that resolves to app position entities
   */
  private async _buildAppPositions(
    positions: Array<ZerionBalance>,
    isTestnet: boolean,
  ): Promise<Array<AppPosition>> {
    const appPositions = await Promise.all(
      positions.map(async (position): Promise<AppPosition | null> => {
        const networkName = position.relationships?.chain?.data?.id;
        if (!networkName) {
          return null;
        }

        const chainId = await this._mapNetworkToChainId(networkName, isTestnet);
        if (!chainId) {
          return null;
        }

        const impl = position.attributes.fungible_info.implementations.find(
          (i) => i.chain_id === networkName,
        );
        if (!impl) {
          return null;
        }

        if (impl.address !== null && !isAddress(impl.address)) {
          return null;
        }

        const address = impl.address ? getAddress(impl.address) : null;

        const poolAddress = position.attributes.pool_address;
        const receiptTokenAddress =
          poolAddress != null && isAddress(poolAddress)
            ? getAddress(poolAddress)
            : undefined;

        return {
          key: position.id,
          type: position.attributes.position_type,
          name: position.attributes.name,
          groupId: position.attributes.group_id ?? undefined,
          tokenInfo: {
            address,
            decimals: impl.decimals,
            symbol: position.attributes.fungible_info.symbol ?? '',
            name: position.attributes.fungible_info.name ?? '',
            logoUri: position.attributes.fungible_info.icon?.url ?? '',
            chainId,
            trusted: !(position.attributes.flags.is_trash ?? false),
            type:
              address === null ||
              address === '0x0000000000000000000000000000000000000000'
                ? 'NATIVE_TOKEN'
                : 'ERC20',
            fungibleId: position.relationships?.fungible?.data.id ?? null,
          },
          receiptTokenAddress,
          balance: position.attributes.quantity.int,
          balanceFiat:
            position.attributes.value !== null
              ? getNumberString(position.attributes.value)
              : undefined,
          priceChangePercentage1d:
            position.attributes.changes?.percent_1d !== null &&
            position.attributes.changes?.percent_1d !== undefined
              ? getNumberString(position.attributes.changes.percent_1d)
              : undefined,
        };
      }),
    );

    return appPositions.filter((pos): pos is AppPosition => pos !== null);
  }

  /**
   * Calculates total fiat value of positions.
   *
   * @param {Array<ZerionBalance>} positions - Positions to calculate balance for
   * @returns {number} Total fiat value
   */
  private _calculateTotalBalance(positions: Array<ZerionBalance>): number {
    return positions.reduce((sum, position) => {
      return sum + (position.attributes.value ?? 0);
    }, 0);
  }

  /**
   * Calculates total fiat value of app positions.
   *
   * @param {Array<ZerionBalance>} positions - App positions to calculate balance for
   * @returns {number} Total fiat value
   */
  private _calculatePositionsBalance(positions: Array<ZerionBalance>): number {
    return positions.reduce((sum, position) => {
      return sum + (position.attributes.value ?? 0);
    }, 0);
  }

  /**
   * Maps Zerion network identifier to chain ID.
   *
   * @param {string} network - Zerion network identifier
   * @param {boolean} isTestnet - Whether this is a testnet request
   * @returns {Promise<string | undefined>} Promise that resolves to chain ID, or undefined if network is unknown
   */
  private _mapNetworkToChainId(
    network: string,
    isTestnet: boolean,
  ): Promise<string | undefined> {
    return this.zerionChainMappingService.getChainIdFromNetwork(
      network,
      isTestnet,
    );
  }
}
