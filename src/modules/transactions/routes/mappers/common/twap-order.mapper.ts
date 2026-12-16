// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable, Module } from '@nestjs/common';
import type { Address, Hex } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { ComposableCowDecoder } from '#/modules/swaps/domain/contracts/decoders/composable-cow-decoder.helper';
import type { GPv2OrderParameters } from '#/modules/swaps/domain/contracts/decoders/gp-v2-decoder.helper';
import {
  type KnownOrder,
  OrderKind,
  OrderStatus,
} from '#/modules/swaps/domain/entities/order.entity';
import { ISwapsRepository } from '#/modules/swaps/domain/swaps.repository';
import { SwapsModule } from '#/modules/swaps/swaps.module';
import { TokenInfo } from '#/modules/transactions/routes/entities/swaps/token-info.entity';
import {
  type TwapOrderInfo,
  TwapOrderTransactionInfo,
} from '#/modules/transactions/routes/entities/swaps/twap-order-info.entity';
import { GPv2OrderHelper } from '#/modules/transactions/routes/helpers/gp-v2-order.helper';
import {
  SwapAppsHelper,
  SwapAppsHelperModule,
} from '#/modules/transactions/routes/helpers/swap-apps.helper';
import {
  SwapOrderHelper,
  SwapOrderHelperModule,
} from '#/modules/transactions/routes/helpers/swap-order.helper';
import {
  TwapOrderHelper,
  TwapOrderHelperModule,
} from '#/modules/transactions/routes/helpers/twap-order.helper';
import { SwapOrderMapperModule } from '#/modules/transactions/routes/mappers/common/swap-order.mapper';

@Injectable()
export class TwapOrderMapper {
  private readonly maxNumberOfParts: number;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    private readonly swapOrderHelper: SwapOrderHelper,
    @Inject(ISwapsRepository)
    private readonly swapsRepository: ISwapsRepository,
    private readonly composableCowDecoder: ComposableCowDecoder,
    private readonly gpv2OrderHelper: GPv2OrderHelper,
    private readonly twapOrderHelper: TwapOrderHelper,
    private readonly swapAppsHelper: SwapAppsHelper,
  ) {
    this.maxNumberOfParts = this.configurationService.getOrThrow(
      'swaps.maxNumberOfParts',
    );
  }

  /**
   * Maps a TWAP order from a given transaction
   *
   * @param chainId - chain the order is on
   * @param safeAddress - "owner" of the order
   * @param transaction - transaction data and execution date
   * @returns mapped {@link TwapOrderTransactionInfo}
   */
  async mapTwapOrder(
    chainId: string,
    safeAddress: Address,
    transaction: { data: Hex; executionDate: Date | null },
  ): Promise<TwapOrderTransactionInfo> {
    // Decode `staticInput` of `createWithContextCall`
    const twapStruct = this.composableCowDecoder.decodeTwapStruct(
      transaction.data,
    );
    if (twapStruct.n === 0n) {
      throw new Error('TWAP order must have at least one part');
    }

    const twapOrderData =
      this.twapOrderHelper.twapStructToPartialOrderInfo(twapStruct);
    const executionDate = transaction.executionDate ?? new Date();

    const fullAppData = await this.swapsRepository.getFullAppData(
      chainId,
      twapStruct.appData,
    );

    if (!this.swapAppsHelper.isAppAllowed(fullAppData)) {
      throw new Error(`Unsupported App: ${fullAppData.fullAppData?.appCode}`);
    }

    const canFetchAllParts = twapStruct.n <= this.maxNumberOfParts;
    const finalPart = this.twapOrderHelper.generateTwapOrderPart({
      twapStruct,
      executionDate,
      index: twapStruct.n - 1n,
    });

    let partsToFetch: Array<GPv2OrderParameters> = [];
    if (transaction.executionDate) {
      partsToFetch = canFetchAllParts
        ? this.twapOrderHelper.generateTwapOrderParts({
            twapStruct,
            executionDate,
          })
        : [finalPart];
    }

    const activePart = transaction.executionDate
      ? this.twapOrderHelper.findActiveTwapOrderPart({
          twapStruct,
          executionDate,
        })
      : null;

    const activeOrderUid = activePart
      ? this.gpv2OrderHelper.computeOrderUid({
          chainId: chainId,
          owner: safeAddress,
          order: activePart,
        })
      : null;

    const partOrders = await this.getPartOrders({
      partsToFetch,
      chainId,
      safeAddress,
    });

    const status = await this.getOrderStatus({
      chainId,
      safeAddress,
      finalPart,
      partOrders,
      activeOrderUid,
      executionDate: transaction.executionDate,
    });

    const executedSellAmount: TwapOrderInfo['executedSellAmount'] =
      canFetchAllParts && partOrders
        ? this.getExecutedSellAmount(partOrders).toString()
        : null;

    const executedBuyAmount: TwapOrderInfo['executedBuyAmount'] =
      canFetchAllParts && partOrders
        ? this.getExecutedBuyAmount(partOrders).toString()
        : null;

    const executedFee: TwapOrderInfo['executedFee'] =
      canFetchAllParts && partOrders
        ? this.getExecutedFee(partOrders).toString()
        : null;

    const [sellToken, buyToken] = await Promise.all([
      this.swapOrderHelper.getToken({
        chainId,
        address: twapStruct.sellToken,
      }),
      this.swapOrderHelper.getToken({
        chainId,
        address: twapStruct.buyToken,
      }),
    ]);

    return new TwapOrderTransactionInfo({
      status,
      kind: twapOrderData.kind,
      class: twapOrderData.class,
      activeOrderUid,
      validUntil: finalPart.validTo,
      sellAmount: twapOrderData.sellAmount,
      buyAmount: twapOrderData.buyAmount,
      executedSellAmount,
      executedBuyAmount,
      executedFee,
      // TODO: still tbd by CoW but this will be expressed in SURPLUS tokens
      // (BUY tokens for SELL orders and SELL tokens for BUY orders)
      executedFeeToken: new TokenInfo({
        address: sellToken.address,
        decimals: sellToken.decimals,
        logoUri: sellToken.logoUri,
        name: sellToken.name,
        symbol: sellToken.symbol,
        trusted: sellToken.trusted,
      }),
      sellToken: new TokenInfo({
        address: sellToken.address,
        decimals: sellToken.decimals,
        logoUri: sellToken.logoUri,
        name: sellToken.name,
        symbol: sellToken.symbol,
        trusted: sellToken.trusted,
      }),
      buyToken: new TokenInfo({
        address: buyToken.address,
        decimals: buyToken.decimals,
        logoUri: buyToken.logoUri,
        name: buyToken.name,
        symbol: buyToken.symbol,
        trusted: buyToken.trusted,
      }),
      receiver: twapStruct.receiver,
      owner: safeAddress,
      fullAppData: fullAppData.fullAppData,
      numberOfParts: twapOrderData.numberOfParts,
      partSellAmount: twapStruct.partSellAmount.toString(),
      minPartLimit: twapStruct.minPartLimit.toString(),
      timeBetweenParts: twapOrderData.timeBetweenParts,
      durationOfPart: twapOrderData.durationOfPart,
      startTime: twapOrderData.startTime,
    });
  }

  private async getPartOrders(args: {
    partsToFetch: Array<GPv2OrderParameters>;
    chainId: string;
    safeAddress: Address;
  }): Promise<Array<KnownOrder> | null> {
    const orders: Array<KnownOrder> = [];

    for (const part of args.partsToFetch) {
      const partFullAppData = await this.swapsRepository.getFullAppData(
        args.chainId,
        part.appData,
      );

      if (!this.swapAppsHelper.isAppAllowed(partFullAppData)) {
        throw new Error(
          `Unsupported App: ${partFullAppData.fullAppData?.appCode}`,
        );
      }

      const orderUid = this.gpv2OrderHelper.computeOrderUid({
        chainId: args.chainId,
        owner: args.safeAddress,
        order: part,
      });
      const order = await this.swapsRepository
        .getOrder(args.chainId, orderUid)
        .catch(() => {
          this.loggingService.warn(
            `Error getting orderUid ${orderUid} from SwapsRepository`,
          );
        });

      if (!order || order.kind === OrderKind.Unknown) {
        // Without every order it's not possible to determine executed amounts/fees
        return null;
      }

      if (!this.swapAppsHelper.isAppAllowed(order)) {
        throw new Error(`Unsupported App: ${order.fullAppData?.appCode}`);
      }

      orders.push(order as KnownOrder);
    }

    return orders;
  }

  private async getOrderStatus(args: {
    chainId: string;
    safeAddress: Address;
    finalPart: GPv2OrderParameters;
    partOrders: Array<KnownOrder> | null;
    activeOrderUid: Address | null;
    executionDate: Date | null;
  }): Promise<OrderStatus> {
    if (!args.executionDate) {
      return OrderStatus.PreSignaturePending;
    }

    const finalOrderUid = this.gpv2OrderHelper.computeOrderUid({
      chainId: args.chainId,
      owner: args.safeAddress,
      order: args.finalPart,
    });

    // Check active or final order order
    const orderUidToCheck = args.activeOrderUid ?? finalOrderUid;

    try {
      // If already fetched (and exists), we don't need fetch it again
      const orderAlreadyFetched = args.partOrders?.find((order) => {
        return order.uid === orderUidToCheck;
      });
      if (!orderAlreadyFetched) {
        // Check if we can get the order (if it "exists")
        await this.swapsRepository.getOrder(args.chainId, orderUidToCheck);
      }

      // We successfully fetched the final order OR the active order matches
      // that of the final order meaning that the final order was created and
      // we therefore know the TWAP was fulfilled
      // Note: the final order of a TWAP can expire but as it would inherently
      // be partially filled, we consider expired final orders as fulfilled
      if (!args.activeOrderUid || args.activeOrderUid === finalOrderUid) {
        return OrderStatus.Fulfilled;
      }

      // We successfully fetched the active order and it is not the final one
      // meaning that the TWAP is still open
      return OrderStatus.Open;
    } catch (error) {
      if (this.isNotFound(error)) {
        // The order doesn't exist, so it was cancelled
        return OrderStatus.Cancelled;
      }

      // Any other error (e.g. rate limit, timeout) says nothing about the
      // order, so we must not report it as cancelled. Logged at debug level,
      // as rate limits from CoW are frequent.
      this.loggingService.debug({
        message: 'Failed to get TWAP order status from SwapsRepository',
        orderUid: orderUidToCheck,
        statusCode: error instanceof DataSourceError ? error.code : undefined,
      });
      return OrderStatus.Unknown;
    }
  }

  private isNotFound(error: unknown): boolean {
    return (
      error instanceof DataSourceError && error.code === HttpStatus.NOT_FOUND
    );
  }

  private getExecutedSellAmount(orders: Array<KnownOrder>): bigint {
    return orders.reduce((acc, order) => {
      return acc + BigInt(order.executedSellAmount);
    }, BigInt(0));
  }

  private getExecutedBuyAmount(orders: Array<KnownOrder>): bigint {
    return orders.reduce((acc, order) => {
      return acc + BigInt(order.executedBuyAmount);
    }, BigInt(0));
  }

  private getExecutedFee(orders: Array<KnownOrder>): bigint {
    return orders.reduce((acc, order) => {
      return acc + BigInt(order.executedFee ?? BigInt(0));
    }, BigInt(0));
  }
}

@Module({
  imports: [
    SwapOrderHelperModule,
    SwapsModule,
    SwapOrderMapperModule,
    TwapOrderHelperModule,
    SwapAppsHelperModule,
  ],
  providers: [ComposableCowDecoder, GPv2OrderHelper, TwapOrderMapper],
  exports: [TwapOrderMapper],
})
export class TwapOrderMapperModule {}
