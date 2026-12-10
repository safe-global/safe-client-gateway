// SPDX-License-Identifier: FSL-1.1-MIT
import {
  BadRequestException,
  HttpStatus,
  Inject,
  Injectable,
} from '@nestjs/common';
import sortBy from 'lodash/sortBy';
import type { Address, Hex } from 'viem';
import {
  getAddress,
  isAddress,
  isAddressEqual,
  parseEther,
  parseUnits,
} from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  SAFE_QUEUE_SERVICE_MAX_LIMIT,
  SAFE_QUEUE_SERVICE_MAX_SAFES,
} from '#/domain/common/constants';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { IFeatureFlagService } from '#/modules/chains/feature-flags/feature-flag.service.interface';
import { IDataDecoderRepository } from '#/modules/data-decoder/domain/v2/data-decoder.repository.interface';
import { ISafePolicyGuardConfigurationRequestsRepository } from '#/modules/policies/domain/safe-policy-guard-configuration-requests.repository.interface';
import type { ChainMultisigTransaction } from '#/modules/safe/domain/entities/chain-multisig-transaction.entity';
import type { ChainSafe } from '#/modules/safe/domain/entities/chain-safe.entity';
import type { ChainSafeAddress } from '#/modules/safe/domain/entities/chain-safe-address.entity';
import type { MultisigTransaction as DomainMultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { getChainSafeKey } from '#/modules/safe/domain/helpers/chain-safe-key.helper';
import type { SafeRepository } from '#/modules/safe/domain/safe.repository';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import { ITokenRepository } from '#/modules/tokens/domain/token.repository.interface';
import type { AddConfirmationDto } from '#/modules/transactions/domain/entities/add-confirmation.dto.entity';
import type { ProposeTransactionDto } from '#/modules/transactions/domain/entities/propose-transaction.dto.entity';
import {
  MODULE_TRANSACTION_PREFIX,
  MULTISIG_TRANSACTION_PREFIX,
  TRANSACTION_ID_SEPARATOR,
  TRANSFER_PREFIX,
  WORKSPACE_NOTES_FLAG,
} from '#/modules/transactions/routes/constants';
import { ConflictType } from '#/modules/transactions/routes/entities/conflict-type.entity';
import type { CreationTransaction } from '#/modules/transactions/routes/entities/creation-transaction.entity';
import { IncomingTransfer } from '#/modules/transactions/routes/entities/incoming-transfer.entity';
import { ModuleTransaction } from '#/modules/transactions/routes/entities/module-transaction.entity';
import { MultisigTransaction } from '#/modules/transactions/routes/entities/multisig-transaction.entity';
import type { PreviewTransactionDto } from '#/modules/transactions/routes/entities/preview-transaction.dto.entity';
import type { QueuedItem } from '#/modules/transactions/routes/entities/queued-item.entity';
import type {
  SpaceQueue,
  SpaceQueueItems,
} from '#/modules/transactions/routes/entities/space-queued-item-page.entity';
import type { TransactionDetails } from '#/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import { TransactionItem } from '#/modules/transactions/routes/entities/transaction-item.entity';
import type { TransactionItemPage } from '#/modules/transactions/routes/entities/transaction-item-page.entity';
import type { TransactionPreview } from '#/modules/transactions/routes/entities/transaction-preview.entity';
import {
  PUBLIC_NOTES_READ_ONLY_MESSAGE,
  proposalHasPublicNote,
} from '#/modules/transactions/routes/helpers/public-note.helper';
import { ModuleTransactionMapper } from '#/modules/transactions/routes/mappers/module-transactions/module-transaction.mapper';
import { ModuleTransactionDetailsMapper } from '#/modules/transactions/routes/mappers/module-transactions/module-transaction-details.mapper';
import { MultisigTransactionMapper } from '#/modules/transactions/routes/mappers/multisig-transactions/multisig-transaction.mapper';
import { MultisigTransactionDetailsMapper } from '#/modules/transactions/routes/mappers/multisig-transactions/multisig-transaction-details.mapper';
import { QueuedItemsMapper } from '#/modules/transactions/routes/mappers/queued-items/queued-items.mapper';
import { TransactionPreviewMapper } from '#/modules/transactions/routes/mappers/transaction-preview.mapper';
import { TransactionsHistoryMapper } from '#/modules/transactions/routes/mappers/transactions-history.mapper';
import { TransferMapper } from '#/modules/transactions/routes/mappers/transfers/transfer.mapper';
import { TransferDetailsMapper } from '#/modules/transactions/routes/mappers/transfers/transfer-details.mapper';
import { AddressInfoHelper } from '#/routes/common/address-info/address-info.helper';
import type { Page } from '#/routes/common/entities/page.entity';
import {
  buildNextPageURL,
  buildPreviousPageURL,
  cursorUrlFromLimitAndOffset,
  PaginationData,
} from '#/routes/common/pagination/pagination.data';

@Injectable()
export class TransactionsService {
  private readonly isFilterValueParsingEnabled: boolean;
  private readonly maxSpaceQueuePages: number;

  constructor(
    @Inject(ISafeRepository) private readonly safeRepository: SafeRepository,
    @Inject(IDataDecoderRepository)
    private readonly dataDecoderRepository: IDataDecoderRepository,
    private readonly multisigTransactionMapper: MultisigTransactionMapper,
    private readonly transferMapper: TransferMapper,
    private readonly moduleTransactionMapper: ModuleTransactionMapper,
    private readonly queuedItemsMapper: QueuedItemsMapper,
    private readonly transactionsHistoryMapper: TransactionsHistoryMapper,
    private readonly transactionPreviewMapper: TransactionPreviewMapper,
    private readonly moduleTransactionDetailsMapper: ModuleTransactionDetailsMapper,
    private readonly multisigTransactionDetailsMapper: MultisigTransactionDetailsMapper,
    private readonly transferDetailsMapper: TransferDetailsMapper,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(ITokenRepository)
    private readonly tokenRepository: ITokenRepository,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly addressInfoHelper: AddressInfoHelper,
    @Inject(IFeatureFlagService)
    private readonly featureFlagService: IFeatureFlagService,
    @Inject(ISafePolicyGuardConfigurationRequestsRepository)
    private readonly configurationRequestsRepository: ISafePolicyGuardConfigurationRequestsRepository,
  ) {
    this.isFilterValueParsingEnabled = this.configurationService.getOrThrow(
      'features.filterValueParsing',
    );
    this.maxSpaceQueuePages = this.configurationService.getOrThrow(
      'spaces.transactionQueue.maxPages',
    );
  }

  async getById(args: {
    chainId: string;
    txId: string;
  }): Promise<TransactionDetails> {
    const [txType, safeAddress, id] = args.txId.split(TRANSACTION_ID_SEPARATOR);

    switch (txType) {
      case MODULE_TRANSACTION_PREFIX: {
        const tx = await this.safeRepository.getModuleTransaction({
          chainId: args.chainId,
          moduleTransactionId: id,
        });
        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          });
        return this.moduleTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          dataDecoded,
        );
      }

      case TRANSFER_PREFIX: {
        if (!isAddress(safeAddress)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        const [transfer, safe] = await Promise.all([
          this.safeRepository.getTransfer({
            chainId: args.chainId,
            transferId: id,
          }),
          this.safeRepository.getSafe({
            chainId: args.chainId,
            // We can't checksum outside of case as some IDs don't contain addresses
            address: getAddress(safeAddress),
          }),
        ]);
        return this.transferDetailsMapper.mapDetails(
          args.chainId,
          transfer,
          safe,
        );
      }

      case MULTISIG_TRANSACTION_PREFIX: {
        if (!isAddress(safeAddress)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        const [tx, safe] = await Promise.all([
          this.safeRepository.getMultiSigTransaction({
            chainId: args.chainId,
            safeTransactionHash: id,
          }),
          this.safeRepository.getSafe({
            chainId: args.chainId,
            // We can't checksum outside of case as some IDs don't contain addresses
            address: getAddress(safeAddress),
          }),
        ]);

        if (!isAddressEqual(tx.safe, safe.address)) {
          throw new BadRequestException('Invalid transaction ID');
        }

        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          });

        return this.multisigTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          safe,
          dataDecoded,
        );
      }

      // txId is safeTxHash
      default: {
        const tx = await this.safeRepository.getMultiSigTransaction({
          chainId: args.chainId,
          safeTransactionHash: args.txId,
        });
        const [safe, dataDecoded] = await Promise.all([
          this.safeRepository.getSafe({
            chainId: args.chainId,
            address: tx.safe,
          }),
          this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: tx,
          }),
        ]);
        return this.multisigTransactionDetailsMapper.mapDetails(
          args.chainId,
          tx,
          safe,
          dataDecoded,
        );
      }
    }
  }

  async getMultisigTransactions(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    paginationData: PaginationData;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: Address;
    value?: string;
    nonce?: string;
  }): Promise<Partial<Page<MultisigTransaction>>> {
    const domainTransactions =
      await this.safeRepository.getMultisigTransactions({
        ...args,
        ...(this.isFilterValueParsingEnabled &&
          args.value && {
            value: await this.parseTokenValue({
              ...args,
              value: args.value,
            }),
          }),
        limit: args.paginationData.limit,
        offset: args.paginationData.offset,
      });

    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const decodedTransactions = await Promise.all(
      domainTransactions.results.map(async (transaction) => ({
        transaction,
        dataDecoded: await this.dataDecoderRepository.getTransactionDataDecoded(
          { chainId: args.chainId, transaction },
        ),
      })),
    );
    const addressLookups = this.addressInfoHelper.createLookups(args.chainId);
    const mappedTransactions = await Promise.all(
      decodedTransactions.map(({ transaction, dataDecoded }) => {
        return this.multisigTransactionMapper.mapTransaction(
          args.chainId,
          transaction,
          safeInfo,
          dataDecoded,
          addressLookups,
        );
      }),
    );

    const results = mappedTransactions.map((mappedTransaction) => {
      return new MultisigTransaction(mappedTransaction, ConflictType.None);
    });
    const nextURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.next,
    );
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.previous,
    );

    return {
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  /**
   * Deletes a queued transaction, then the policy configuration requests of
   * it. The transaction is already gone when they are deleted, so a failure is
   * logged, not thrown: the hook event of the deletion deletes them too.
   */
  async deleteTransaction(args: {
    chainId: string;
    safeTxHash: Hex;
    signature: string;
  }): Promise<void> {
    const safeAddress = await this.safeRepository.deleteTransaction(args);

    try {
      await this.configurationRequestsRepository.deleteByTransaction({
        chainId: args.chainId,
        safeAddress,
        safeTxHash: args.safeTxHash,
      });
    } catch (error) {
      this.loggingService.warn({
        message:
          'Could not delete the policy configuration requests of a deleted transaction',
        chainId: args.chainId,
        safeTxHash: args.safeTxHash,
        error: asError(error).message,
      });
    }
  }

  async addConfirmation(args: {
    chainId: string;
    safeTxHash: string;
    addConfirmationDto: AddConfirmationDto;
  }): Promise<TransactionDetails> {
    await this.safeRepository.addConfirmation(args);
    const transaction = await this.safeRepository.getMultiSigTransaction({
      chainId: args.chainId,
      safeTransactionHash: args.safeTxHash,
    });
    const [safe, dataDecoded] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: transaction.safe,
      }),
      this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction,
      }),
    ]);

    return this.multisigTransactionDetailsMapper.mapDetails(
      args.chainId,
      transaction,
      safe,
      dataDecoded,
    );
  }

  async getModuleTransactions(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    to?: string;
    module?: string;
    txHash?: string;
    paginationData?: PaginationData;
  }): Promise<Page<ModuleTransaction>> {
    const domainTransactions = await this.safeRepository.getModuleTransactions({
      ...args,
      limit: args.paginationData?.limit,
      offset: args.paginationData?.offset,
    });

    const addressLookups = this.addressInfoHelper.createLookups(args.chainId);
    const results = await Promise.all(
      domainTransactions.results.map(async (domainTransaction) => {
        const dataDecoded =
          await this.dataDecoderRepository.getTransactionDataDecoded({
            chainId: args.chainId,
            transaction: domainTransaction,
          });
        return new ModuleTransaction(
          await this.moduleTransactionMapper.mapTransaction(
            args.chainId,
            domainTransaction,
            dataDecoded,
            addressLookups,
          ),
        );
      }),
    );
    const nextURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.next,
    );
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      domainTransactions.previous,
    );

    return {
      count: domainTransactions.count,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async getIncomingTransfers(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: Address;
    value?: string;
    tokenAddress?: Address;
    paginationData?: PaginationData;
    onlyTrusted: boolean;
  }): Promise<Partial<Page<IncomingTransfer>>> {
    const transfers = await this.safeRepository.getIncomingTransfers({
      ...args,
      ...(this.isFilterValueParsingEnabled &&
        args.value && {
          value: await this.parseTokenValue({
            ...args,
            value: args.value,
          }),
        }),
      limit: args.paginationData?.limit,
      offset: args.paginationData?.offset,
    });

    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const results = (
      await this.transferMapper.mapTransfers({
        chainId: args.chainId,
        transfers: transfers.results,
        safe: safeInfo,
        onlyTrusted: args.onlyTrusted,
        addressLookups: this.addressInfoHelper.createLookups(args.chainId),
      })
    ).map((incomingTransfer) => new IncomingTransfer(incomingTransfer));

    const nextURL = cursorUrlFromLimitAndOffset(args.routeUrl, transfers.next);
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      transfers.previous,
    );

    return {
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async getOutgoingTransfers(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    executionDateGte?: string;
    executionDateLte?: string;
    to?: Address;
    tokenAddress?: Address;
    paginationData?: PaginationData;
    onlyTrusted: boolean;
  }): Promise<Partial<Page<TransactionItem>>> {
    const [transfers, safeInfo] = await Promise.all([
      this.safeRepository.getTransfers({
        chainId: args.chainId,
        safeAddress: args.safeAddress,
        executionDateGte: args.executionDateGte,
        executionDateLte: args.executionDateLte,
        to: args.to,
        // Only transfers sent by the Safe
        from: args.safeAddress,
        tokenAddress: args.tokenAddress,
        limit: args.paginationData?.limit,
        offset: args.paginationData?.offset,
      }),
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: args.safeAddress,
      }),
    ]);
    const results = (
      await this.transferMapper.mapTransfers({
        chainId: args.chainId,
        transfers: transfers.results,
        safe: safeInfo,
        onlyTrusted: args.onlyTrusted,
        addressLookups: this.addressInfoHelper.createLookups(args.chainId),
      })
    ).map((transfer) => new TransactionItem(transfer));

    const nextURL = cursorUrlFromLimitAndOffset(args.routeUrl, transfers.next);
    const previousURL = cursorUrlFromLimitAndOffset(
      args.routeUrl,
      transfers.previous,
    );

    return {
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async previewTransaction(args: {
    chainId: string;
    safeAddress: Address;
    previewTransactionDto: PreviewTransactionDto;
  }): Promise<TransactionPreview> {
    const safe = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    return this.transactionPreviewMapper.mapTransactionPreview(
      args.chainId,
      safe,
      args.previewTransactionDto,
    );
  }

  async getTransactionQueue(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    paginationData: PaginationData;
  }): Promise<Page<QueuedItem>> {
    const pagination = this.getAdjustedPaginationForQueue(args.paginationData);
    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const transactions = await this.safeRepository.getTransactionQueue({
      chainId: args.chainId,
      safe: safeInfo,
      limit: pagination.limit,
      offset: pagination.offset,
    });

    const nextURL = buildNextPageURL(args.routeUrl, transactions.count);
    const previousURL = buildPreviousPageURL(args.routeUrl);
    const results = await this.queuedItemsMapper.getQueuedItems(
      this.adjustTransactionsPage(transactions),
      safeInfo,
      args.chainId,
      this.getPreviousPageLastNonce(transactions, args.paginationData),
      this.getNextPageFirstNonce(transactions),
    );

    return {
      count: results.length,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  /**
   * The merged queue of several Safes, in nonce order and grouped by Safe
   * address and chain, read up to `spaces.transactionQueue.maxPages` pages of
   * the queue service. With a `limit`, only the first `limit` transactions by
   * nonce, across every Safe, are read. Each Safe's transactions are mapped
   * against that Safe.
   */
  async getTransactionQueueForSafes(args: {
    spaceId: number;
    safes: ReadonlyArray<ChainSafeAddress>;
    limit?: number;
  }): Promise<SpaceQueue> {
    const { requested, unavailableSafes } = this.partitionQueueSafes(
      args.safes,
    );
    const safes = await this.loadQueueSafes(requested, unavailableSafes);
    if (safes.length === 0) {
      return {
        count: 0,
        next: null,
        previous: null,
        results: {},
        unavailableSafes,
      };
    }

    const queue = await this.getQueueOfSafes({
      spaceId: args.spaceId,
      safes,
      limit: args.limit,
    }).catch((error: unknown) => {
      this.loggingService.warn({
        message: 'Failed to load the queue of the Space Safes',
        error: asError(error).message,
      });
      return null;
    });
    // The Space stays readable: its Safes are reported as unavailable instead.
    if (!queue) {
      unavailableSafes.push(
        ...safes.map(({ chainId, safe }) => ({
          chainId,
          safeAddress: safe.address,
        })),
      );
      return {
        count: 0,
        next: null,
        previous: null,
        results: {},
        unavailableSafes,
      };
    }
    const safesByKey = new Map(
      safes.map(({ chainId, safe }) => [
        getChainSafeKey(chainId, safe.address),
        safe,
      ]),
    );

    return {
      count: queue.count,
      next: null,
      previous: null,
      results: await this.mapQueueBySafe(queue.transactions, safesByKey),
      unavailableSafes,
    };
  }

  /**
   * The merged queue, one queue service page at a time: the first page gives
   * the count, and the remaining pages, up to `maxSpaceQueuePages` in all, are
   * fetched together. A `limit` stops the read at its `limit`th transaction.
   */
  private async getQueueOfSafes(args: {
    spaceId: number;
    safes: Array<ChainSafe>;
    limit?: number;
  }): Promise<{
    count: number | null;
    transactions: Array<ChainMultisigTransaction>;
  }> {
    const getPage = (
      offset: number,
      limit = SAFE_QUEUE_SERVICE_MAX_LIMIT,
    ): ReturnType<SafeRepository['getTransactionQueueForSafes']> =>
      this.safeRepository.getTransactionQueueForSafes({
        spaceId: args.spaceId,
        safes: args.safes,
        limit,
        offset,
      });
    const limit = args.limit ?? Number.POSITIVE_INFINITY;
    const firstPage = await getPage(
      0,
      Math.min(limit, SAFE_QUEUE_SERVICE_MAX_LIMIT),
    );
    const pageCount = Math.min(
      Math.ceil(
        Math.min(firstPage.count ?? 0, limit) / SAFE_QUEUE_SERVICE_MAX_LIMIT,
      ),
      this.maxSpaceQueuePages,
    );
    const nextPages = await Promise.all(
      Array.from({ length: Math.max(pageCount - 1, 0) }, (_, index) => {
        const offset = (index + 1) * SAFE_QUEUE_SERVICE_MAX_LIMIT;
        return getPage(
          offset,
          Math.min(limit - offset, SAFE_QUEUE_SERVICE_MAX_LIMIT),
        );
      }),
    );
    return {
      count: firstPage.count,
      transactions: [firstPage, ...nextPages].flatMap(({ results }) => results),
    };
  }

  private partitionQueueSafes(safes: ReadonlyArray<ChainSafeAddress>): {
    requested: Array<ChainSafeAddress>;
    unavailableSafes: Array<ChainSafeAddress>;
  } {
    const requested: Array<ChainSafeAddress> = [];
    const unavailableSafes: Array<ChainSafeAddress> = [];
    const seen = new Set<string>();
    const addresses = new Set<string>();
    for (const { chainId, safeAddress } of safes) {
      const key = getChainSafeKey(chainId, safeAddress);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const normalizedAddress = safeAddress.toLowerCase();
      if (
        !addresses.has(normalizedAddress) &&
        addresses.size >= SAFE_QUEUE_SERVICE_MAX_SAFES
      ) {
        unavailableSafes.push({ chainId, safeAddress });
        continue;
      }
      addresses.add(normalizedAddress);
      requested.push({ chainId, safeAddress });
    }
    return { requested, unavailableSafes };
  }

  /**
   * Safe information for every requested Safe. A Safe that cannot be loaded
   * (not deployed on that chain, or its chain unreachable) is reported as
   * unavailable instead of failing the whole queue upstream.
   */
  private async loadQueueSafes(
    requested: Array<ChainSafeAddress>,
    unavailableSafes: Array<ChainSafeAddress>,
  ): Promise<Array<ChainSafe>> {
    const results = await Promise.allSettled(
      requested.map(({ chainId, safeAddress }) =>
        this.safeRepository.getSafe({ chainId, address: safeAddress }),
      ),
    );
    const safes: Array<ChainSafe> = [];
    results.forEach((result, index) => {
      const { chainId, safeAddress } = requested[index];
      if (result.status === 'fulfilled') {
        safes.push({ chainId, safe: result.value });
        return;
      }
      // An undeployed Safe is expected in a Space; anything else is worth a look.
      if (!this.isNotFound(result.reason)) {
        this.loggingService.warn({
          message: 'Failed to load Safe; leaving it out of the Space queue',
          chainId,
          address: safeAddress,
          error: asError(result.reason).message,
        });
      }
      unavailableSafes.push({ chainId, safeAddress });
    });
    return safes;
  }

  private async mapQueueBySafe(
    transactions: Array<ChainMultisigTransaction>,
    safesByKey: Map<string, Safe>,
  ): Promise<SpaceQueueItems> {
    const sorted = sortBy(
      transactions,
      ({ transaction }): number => transaction.nonce,
    );

    const groups = new Map<
      string,
      {
        chainId: string;
        safe: Safe;
        transactions: Array<DomainMultisigTransaction>;
      }
    >();
    for (const { chainId, transaction } of sorted) {
      const key = getChainSafeKey(chainId, transaction.safe);
      const safe = safesByKey.get(key);
      if (!safe) {
        continue;
      }
      const group = groups.get(key);
      if (group) {
        group.transactions.push(transaction);
      } else {
        groups.set(key, { chainId, safe, transactions: [transaction] });
      }
    }

    const mapped = await Promise.all(
      Array.from(groups.values()).map(async (group) => ({
        ...group,
        items: await this.queuedItemsMapper.getQueuedItems(
          {
            count: group.transactions.length,
            next: null,
            previous: null,
            results: group.transactions,
          },
          group.safe,
          group.chainId,
          null,
          null,
        ),
      })),
    );

    const results: SpaceQueueItems = {};
    for (const { chainId, safe, items } of mapped) {
      results[safe.address] = { ...results[safe.address], [chainId]: items };
    }
    return results;
  }

  private isNotFound(error: unknown): boolean {
    return (
      error instanceof DataSourceError && error.code === HttpStatus.NOT_FOUND
    );
  }

  private getAdjustedPaginationForHistory(
    paginationData: PaginationData,
  ): PaginationData {
    if (paginationData.offset > 0) {
      return new PaginationData(
        paginationData.limit + 1,
        paginationData.offset - 1,
      );
    }
    return paginationData;
  }

  async getTransactionHistory(args: {
    chainId: string;
    routeUrl: Readonly<URL>;
    safeAddress: Address;
    paginationData: PaginationData;
    timezoneOffsetMs: number;
    onlyTrusted: boolean;
    showImitations: boolean;
    timezone?: string;
  }): Promise<TransactionItemPage> {
    const paginationDataAdjusted = this.getAdjustedPaginationForHistory(
      args.paginationData,
    );
    const domainTransactions = await this.safeRepository.getTransactionHistory({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      limit: paginationDataAdjusted.limit,
      offset: paginationDataAdjusted.offset,
    });
    const nextURL = buildNextPageURL(args.routeUrl, domainTransactions.count);
    const previousURL = buildPreviousPageURL(args.routeUrl);
    if (nextURL == null) {
      // If creation is not indexed, we shouldn't block the entire history
      try {
        const creationTransaction =
          await this.safeRepository.getCreationTransaction({
            chainId: args.chainId,
            safeAddress: args.safeAddress,
          });
        domainTransactions.results.push(creationTransaction);
      } catch (error) {
        this.loggingService.warn(error);
      }
    }
    const safeInfo = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });
    const results = await this.transactionsHistoryMapper.mapTransactionsHistory(
      args.chainId,
      domainTransactions.results,
      safeInfo,
      args.paginationData.offset,
      args.timezoneOffsetMs,
      args.onlyTrusted,
      args.showImitations,
      args.timezone,
    );

    return {
      count: domainTransactions.count,
      next: nextURL?.toString() ?? null,
      previous: previousURL?.toString() ?? null,
      results,
    };
  }

  async proposeTransaction(args: {
    chainId: string;
    safeAddress: Address;
    proposeTransactionDto: ProposeTransactionDto;
  }): Promise<TransactionDetails> {
    await this.submitProposal(args);
    return await this.getProposedTransactionDetails({
      chainId: args.chainId,
      safeAddress: args.safeAddress,
      safeTxHash: args.proposeTransactionDto.safeTxHash,
    });
  }

  /** Sends a proposal upstream: the step a Workspace note is saved after. */
  async submitProposal(args: {
    chainId: string;
    safeAddress: Address;
    proposeTransactionDto: ProposeTransactionDto;
  }): Promise<void> {
    await this.assertPublicNoteAllowed(args);
    this.logProposeTx(args);
    await this.safeRepository.proposeTransaction(args);
  }

  /** Public notes are read-only only where Workspace notes replace them. */
  private async assertPublicNoteAllowed(args: {
    chainId: string;
    proposeTransactionDto: ProposeTransactionDto;
  }): Promise<void> {
    if (!proposalHasPublicNote(args.proposeTransactionDto)) {
      return;
    }
    const isWorkspaceNotesEnabled =
      await this.featureFlagService.isFeatureEnabled(
        args.chainId,
        WORKSPACE_NOTES_FLAG,
      );
    if (isWorkspaceNotesEnabled) {
      throw new HttpExceptionNoLog(
        PUBLIC_NOTES_READ_ONLY_MESSAGE,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }

  /** The details of a transaction {@link submitProposal} just proposed. */
  async getProposedTransactionDetails(args: {
    chainId: string;
    safeAddress: Address;
    safeTxHash: string;
  }): Promise<TransactionDetails> {
    const domainTransaction = await this.safeRepository.getMultiSigTransaction({
      chainId: args.chainId,
      safeTransactionHash: args.safeTxHash,
    });
    const [safe, dataDecoded] = await Promise.all([
      this.safeRepository.getSafe({
        chainId: args.chainId,
        address: args.safeAddress,
      }),
      this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction: domainTransaction,
      }),
    ]);

    return this.multisigTransactionDetailsMapper.mapDetails(
      args.chainId,
      domainTransaction,
      safe,
      dataDecoded,
    );
  }

  async getCreationTransaction(args: {
    chainId: string;
    safeAddress: Address;
  }): Promise<CreationTransaction> {
    const tx = await this.safeRepository.getCreationTransaction(args);
    const dataDecoded =
      await this.dataDecoderRepository.getTransactionDataDecoded({
        chainId: args.chainId,
        transaction: tx,
      });
    return {
      ...tx,
      dataDecoded,
    };
  }

  /**
   * Adjusts the pagination data to return extra items in both "edges" of the current page:
   * - If it is the first page (offset 0), then return offset: 0, limit: limit + 1.
   * - If it is not the first page, then return offset: offset - 1, limit: limit + 2.
   * @param paginationData pagination data to adjust.
   * @returns pagination data adjusted.
   */
  private getAdjustedPaginationForQueue(
    paginationData: PaginationData,
  ): PaginationData {
    if (paginationData.offset === 0) {
      return new PaginationData(
        paginationData.limit + 1,
        paginationData.offset,
      );
    }
    return new PaginationData(
      paginationData.limit + 2,
      paginationData.offset - 1,
    );
  }

  private async parseTokenValue(args: {
    chainId: string;
    value: string;
    tokenAddress?: Address;
  }): Promise<string> {
    if (!args.tokenAddress) {
      return parseEther(args.value).toString();
    }
    const token = await this.tokenRepository.getToken({
      chainId: args.chainId,
      address: args.tokenAddress,
    });
    return parseUnits(args.value, token.decimals).toString();
  }

  private getNextPageFirstNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return this.hasNextPage(page) ? this.getLastTransactionNonce(page) : null;
  }

  private getPreviousPageLastNonce(
    page: Page<DomainMultisigTransaction>,
    paginationData?: PaginationData,
  ): number | null {
    return paginationData?.offset ? this.getFirstTransactionNonce(page) : null;
  }

  /**
   * If the page has next page, returns a copy of the original transactions page without its last element.
   * Otherwise the original page of transactions is returned.
   *
   * @param page page of Transactions.
   * @returns transactions array without its first element if there is next page.
   */
  private adjustTransactionsPage(
    page: Page<DomainMultisigTransaction>,
  ): Page<DomainMultisigTransaction> {
    return this.hasNextPage(page)
      ? { ...page, results: page.results.slice(0, -1) }
      : page;
  }

  /**
   * Checks the if page contains a next cursor.
   */
  private hasNextPage(page: Page<DomainMultisigTransaction>): boolean {
    return page.next !== null;
  }

  private getFirstTransactionNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return page.results[0]?.nonce ?? null;
  }

  private getLastTransactionNonce(
    page: Page<DomainMultisigTransaction>,
  ): number | null {
    return page.results.at(-1)?.nonce ?? null;
  }

  private logProposeTx(
    args: Parameters<TransactionsService['proposeTransaction']>[0],
  ): void {
    this.loggingService.info({
      transaction: args.proposeTransactionDto,
      safeAddress: args.safeAddress,
      chainId: args.chainId,
      type: LogType.TransactionPropose,
    });
  }
}
