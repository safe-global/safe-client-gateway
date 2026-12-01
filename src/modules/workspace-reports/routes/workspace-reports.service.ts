// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { batched } from '#/domain/common/utils/batch';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import type { PortfolioSnapshot } from '#/modules/portfolio/domain/entities/portfolio-snapshot.entity';
import { IPortfolioRepository } from '#/modules/portfolio/domain/portfolio.repository.interface';
import {
  getZerionChainIds,
  isZerionChain,
} from '#/modules/portfolio/domain/zerion-chain-routing';
import type { Space } from '#/modules/spaces/datasources/spaces/entities/space.entity.db';
import { IAddressBookItemsRepository } from '#/modules/spaces/domain/address-books/address-book-items.repository.interface';
import type { AddressBookDbItem } from '#/modules/spaces/domain/address-books/entities/address-book-item.db.entity';
import { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import { assertMember } from '#/modules/spaces/domain/space-assert.utils';
import { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import type {
  SpaceReport,
  SpaceReportSafe,
  SpaceReportSafeRow,
} from '#/modules/workspace-reports/routes/entities/workspace-report.dto.entity';
import { WorkspaceReportMapper } from '#/modules/workspace-reports/routes/workspace-report.mapper';
import { IZerionRepository } from '#/modules/zerion/domain/zerion.repository.interface';

/** Only USD until the Workspace currency setting exists. */
const REPORT_CURRENCY = 'USD';

/** Trusted tokens only, like the Assets page. */
const TRUSTED_ONLY = true;

const LOG_SOURCE = 'WorkspaceReportsService';

type ChainRow = SpaceReportSafeRow & { chain: Chain };

/**
 * Values every Safe of a Workspace right now: Zerion snapshots (tokens and
 * DeFi) on the chains Zerion lists, Transaction Service balances elsewhere.
 * A Safe that cannot be read is returned as unavailable; the rest still are.
 */
@Injectable()
export class WorkspaceReportsService {
  private readonly batchSize: number;
  private readonly zerionEnabled: boolean;
  private readonly zerionTestnetsEnabled: boolean;

  constructor(
    @Inject(IMembersRepository)
    private readonly membersRepository: IMembersRepository,
    @Inject(ISpaceSafesRepository)
    private readonly spaceSafesRepository: ISpaceSafesRepository,
    @Inject(IAddressBookItemsRepository)
    private readonly addressBookItemsRepository: IAddressBookItemsRepository,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
    @Inject(IZerionRepository)
    private readonly zerionRepository: IZerionRepository,
    @Inject(IPortfolioRepository)
    private readonly portfolioRepository: IPortfolioRepository,
    @Inject(IBalancesRepository)
    private readonly balancesRepository: IBalancesRepository,
    private readonly mapper: WorkspaceReportMapper,
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    this.batchSize = configurationService.getOrThrow<number>(
      'workspaceReports.batchSize',
    );
    this.zerionEnabled =
      configurationService.getOrThrow<boolean>('features.zerion');
    this.zerionTestnetsEnabled = configurationService.getOrThrow<boolean>(
      'features.zerionTestnets',
    );
  }

  async getNow(
    authPayload: AuthPayload,
    spaceId: Space['id'],
  ): Promise<SpaceReport> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);
    await assertMember(this.membersRepository, spaceId, userId);

    const rows = await this.getRows(spaceId);
    const chains = await this.getChains(rows.map(({ chainId }) => chainId));

    const unavailable: Array<SpaceReportSafe> = [];
    const chainRows: Array<ChainRow> = [];
    for (const row of rows) {
      const chain = chains.get(row.chainId);
      if (chain?.status !== 'fulfilled') {
        this.logUnavailable({
          spaceId,
          chainId: row.chainId,
          reason: `Chain could not be resolved: ${asError(chain?.reason).message}`,
        });
        unavailable.push(this.mapper.unavailable(row));
      } else if (!chain.value.isTestnet) {
        chainRows.push({ ...row, chain: chain.value });
      }
    }

    const safes = await this.fromChainRows(spaceId, chainRows);

    return this.mapper.toReport({
      currency: REPORT_CURRENCY,
      generatedAt: new Date(),
      safes: [...safes, ...unavailable],
    });
  }

  /** The Workspace's Safes, one per chain, named from its address book. */
  private async getRows(
    spaceId: Space['id'],
  ): Promise<Array<SpaceReportSafeRow>> {
    const safes = await this.spaceSafesRepository.findBySpaceId(spaceId);
    // Only the entries of the Workspace's Safes, so only those are decrypted
    const addressBook = await this.addressBookItemsRepository.findByAddresses({
      spaceId,
      addresses: [...new Set(safes.map(({ address }) => address))],
    });
    return safes.map(({ chainId, address }) => ({
      chainId,
      address,
      name: this.findName(addressBook, { chainId, address }),
    }));
  }

  /**
   * The entry for the Safe's address and chain, else any entry for its
   * address: the web names a Workspace Safe by address, across chains.
   */
  private findName(
    addressBook: Array<AddressBookDbItem>,
    safe: { chainId: string; address: Address },
  ): string | null {
    const entries = addressBook.filter(
      ({ address }) => address.toLowerCase() === safe.address.toLowerCase(),
    );
    const entry =
      entries.find(({ chainIds }) => chainIds.includes(safe.chainId)) ??
      entries.at(0);
    return entry?.name ?? null;
  }

  /** Each chain looked up once; a failed lookup makes its Safes unavailable. */
  private async getChains(
    chainIds: Array<string>,
  ): Promise<Map<string, PromiseSettledResult<Chain>>> {
    const uniqueChainIds = [...new Set(chainIds)];
    const settled = await Promise.allSettled(
      uniqueChainIds.map((chainId) => this.chainsRepository.getChain(chainId)),
    );
    return new Map(uniqueChainIds.map((chainId, i) => [chainId, settled[i]]));
  }

  /**
   * Zerion rows from snapshots, the rest from the Transaction Service. Every
   * row is mainnet (testnet rows are dropped), so without the mainnet Zerion
   * chain list no row can be routed: reading the Zerion ones from the
   * Transaction Service would silently leave out their DeFi positions, so
   * all of them are unavailable instead.
   */
  private async fromChainRows(
    spaceId: Space['id'],
    rows: Array<ChainRow>,
  ): Promise<Array<SpaceReportSafe>> {
    const { chainIds, failedEnvironments } = await getZerionChainIds({
      chains: rows.map(({ chain }) => chain),
      zerionEnabled: this.zerionEnabled,
      zerionTestnetsEnabled: this.zerionTestnetsEnabled,
      zerionRepository: this.zerionRepository,
      loggingService: this.loggingService,
      source: LOG_SOURCE,
    });
    if (failedEnvironments.has(false)) {
      return rows.map((row) => {
        this.logUnavailable({
          spaceId,
          chainId: row.chainId,
          reason: 'Zerion chain list unavailable',
        });
        return this.mapper.unavailable(row);
      });
    }
    const onZerion = (row: ChainRow): boolean =>
      isZerionChain(chainIds, row.chain);
    const [zerionSafes, txServiceSafes] = await Promise.all([
      this.fromZerion(
        spaceId,
        rows.filter((row) => onZerion(row)),
      ),
      this.fromTxService(
        spaceId,
        rows.filter((row) => !onZerion(row)),
      ),
    ]);
    return [...zerionSafes, ...txServiceSafes];
  }

  /** One snapshot per address covers all of its chains, so each address is fetched once. */
  private async fromZerion(
    spaceId: Space['id'],
    rows: Array<ChainRow>,
  ): Promise<Array<SpaceReportSafe>> {
    const addresses = [...new Set(rows.map(({ address }) => address))];
    const settled = await batched(addresses, this.batchSize, (address) =>
      this.portfolioRepository.getPortfolioSnapshot({
        address,
        fiatCode: REPORT_CURRENCY,
        trusted: TRUSTED_ONLY,
        isTestnet: false,
      }),
    );
    const snapshots = new Map<Address, PromiseSettledResult<PortfolioSnapshot>>(
      addresses.map((address, i) => [address, settled[i]]),
    );
    return rows.map((row) => {
      const snapshot = snapshots.get(row.address);
      if (snapshot?.status !== 'fulfilled') {
        this.logUnavailable({
          spaceId,
          chainId: row.chainId,
          reason: `Portfolio snapshot failed: ${asError(snapshot?.reason).message}`,
        });
        return this.mapper.unavailable(row);
      }
      return this.mapper.fromSnapshot({ row, snapshot: snapshot.value });
    });
  }

  private async fromTxService(
    spaceId: Space['id'],
    rows: Array<ChainRow>,
  ): Promise<Array<SpaceReportSafe>> {
    const settled = await batched(rows, this.batchSize, async (row) => {
      const balances = await this.balancesRepository.getBalances({
        chain: row.chain,
        safeAddress: row.address,
        fiatCode: REPORT_CURRENCY,
        trusted: TRUSTED_ONLY,
      });
      return { balances, fetchedAt: new Date() };
    });
    return rows.map(({ chain, ...row }, i) => {
      const result = settled[i];
      if (result.status === 'rejected') {
        this.logUnavailable({
          spaceId,
          chainId: row.chainId,
          reason: `Balances failed: ${asError(result.reason).message}`,
        });
        return this.mapper.unavailable(row);
      }
      return this.mapper.fromBalances({ row, chain, ...result.value });
    });
  }

  /** Workspace and chain only: no Safe address in the log. */
  private logUnavailable(args: {
    spaceId: Space['id'];
    chainId: string;
    reason: string;
  }): void {
    this.loggingService.warn({
      type: LogType.PortfolioDegradedServe,
      source: LOG_SOURCE,
      spaceId: args.spaceId,
      chainId: args.chainId,
      balanceSource: 'unavailable',
      detail: args.reason,
    });
  }
}
