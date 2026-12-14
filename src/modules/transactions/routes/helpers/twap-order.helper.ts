// SPDX-License-Identifier: FSL-1.1-MIT
import { Injectable, Module } from '@nestjs/common';
import { type Address, type Hex, isAddressEqual } from 'viem';
import {
  ComposableCowDecoder,
  type TwapStruct,
} from '#/modules/swaps/domain/contracts/decoders/composable-cow-decoder.helper';
import type { GPv2OrderParameters } from '#/modules/swaps/domain/contracts/decoders/gp-v2-decoder.helper';
import {
  BuyTokenBalance,
  OrderClass,
  OrderKind,
  SellTokenBalance,
} from '#/modules/swaps/domain/entities/order.entity';
import {
  DurationAuto,
  DurationLimit,
  StartTimeAtEpoch,
  StartTimeAtMining,
  type TwapOrderInfo,
} from '#/modules/transactions/routes/entities/swaps/twap-order-info.entity';
import {
  TransactionFinder,
  TransactionFinderModule,
} from '#/modules/transactions/routes/helpers/transaction-finder.helper';

/**
 *
 * @see https://github.com/cowprotocol/contracts/blob/1465e69f6935b3ef9ce45d4878e44f0335ef8531/src/ts/order.ts
 */
@Injectable()
export class TwapOrderHelper {
  private static readonly ComposableCowAddress =
    '0xfdaFc9d1902f4e0b84f65F49f244b32b31013b74';

  constructor(
    private readonly transactionFinder: TransactionFinder,
    private readonly composableCowDecoder: ComposableCowDecoder,
  ) {}

  /**
   * Finds a TWAP order in a given transaction, either directly called or in a MultiSend
   *
   * @param args.to - recipient of the transaction
   * @param args.data - data of the transaction
   * @returns TWAP order data if found, otherwise null
   */
  public findTwapOrder(args: { to: Address; data: Hex }): Hex | null {
    return (
      this.transactionFinder.findTransaction(
        ({ to, data }) => {
          return (
            !!to &&
            isAddressEqual(to, TwapOrderHelper.ComposableCowAddress) &&
            this.composableCowDecoder.helpers.isCreateWithContext(data)
          );
        },
        {
          to: args.to,
          data: args.data,
          // Placeholder as we are only interested in the data
          value: '0',
        },
      )?.data ?? null
    );
  }

  /**
   * Maps values of {@link TwapStruct} to partial {@link TwapOrderInfo}
   *
   * @param struct - {@link TwapStruct} to map
   * @returns partial mapping of {@link TwapOrderInfo}
   */
  public twapStructToPartialOrderInfo(
    struct: TwapStruct,
  ): Pick<
    TwapOrderInfo,
    | 'kind'
    | 'class'
    | 'sellAmount'
    | 'buyAmount'
    | 'startTime'
    | 'numberOfParts'
    | 'timeBetweenParts'
    | 'durationOfPart'
  > {
    const {
      n: numberOfParts,
      partSellAmount,
      minPartLimit,
      t: timeBetweenParts,
      t0: startEpoch,
      span,
    } = struct;

    const sellAmount = partSellAmount * numberOfParts;
    const buyAmount = minPartLimit * numberOfParts;

    const isSpanZero = Number(span) === 0;
    const durationOfPart = isSpanZero
      ? new DurationAuto()
      : new DurationLimit(span.toString());

    const startTime = isSpanZero
      ? new StartTimeAtMining()
      : new StartTimeAtEpoch(Number(startEpoch));

    return {
      kind: OrderKind.Sell,
      class: OrderClass.Limit,
      sellAmount: sellAmount.toString(),
      buyAmount: buyAmount.toString(),
      startTime,
      numberOfParts: numberOfParts.toString(),
      timeBetweenParts: Number(timeBetweenParts),
      durationOfPart,
    };
  }

  /**
   * Generates the parts of a TWAP order whose part count is within the lookup limit.
   *
   * @param args.twapStruct - {@link TwapStruct} (decoded `staticInput` of `createWithContext`)
   * @param args.executionDate - date of the TWAP execution
   * @returns array of {@link GPv2OrderParameters} that represent the TWAP order parts
   *
   * Implementation based on CoW Swap app
   * @see https://github.com/cowprotocol/cowswap/blob/1cdfa24c6448e3ebf2c6e3c986cb5d7bfd269aa4/apps/cowswap-frontend/src/modules/twap/updaters/PartOrdersUpdater.tsx#L44
   */
  public generateTwapOrderParts(args: {
    twapStruct: TwapStruct;
    executionDate: Date;
  }): Array<GPv2OrderParameters> {
    return Array.from({ length: Number(args.twapStruct.n) }, (_, index) => {
      return this.generateTwapOrderPart({ ...args, index: BigInt(index) });
    });
  }

  public generateTwapOrderPart(args: {
    twapStruct: TwapStruct;
    executionDate: Date;
    index: bigint;
  }): GPv2OrderParameters {
    const { twapStruct, executionDate, index } = args;

    return {
      sellToken: twapStruct.sellToken,
      buyToken: twapStruct.buyToken,
      receiver: twapStruct.receiver,
      sellAmount: twapStruct.partSellAmount,
      buyAmount: twapStruct.minPartLimit,
      validTo: Number(this.calculateValidTo(twapStruct, executionDate, index)),
      appData: twapStruct.appData,
      feeAmount: 0n,
      kind: OrderKind.Sell,
      partiallyFillable: false,
      sellTokenBalance: SellTokenBalance.Erc20,
      buyTokenBalance: BuyTokenBalance.Erc20,
    };
  }

  public findActiveTwapOrderPart(args: {
    twapStruct: TwapStruct;
    executionDate: Date;
  }): GPv2OrderParameters | null {
    const { twapStruct, executionDate } = args;
    const firstValidTo = this.calculateValidTo(twapStruct, executionDate, 0n);
    const now = BigInt(Math.floor(Date.now() / 1_000));
    if (now < firstValidTo) {
      return this.generateTwapOrderPart({ ...args, index: 0n });
    }

    if (twapStruct.t === 0n) {
      return null;
    }

    // Each deadline advances by t seconds. The active part is the first
    // whose deadline is strictly after now.
    const index = (now - firstValidTo) / twapStruct.t + 1n;
    return index < twapStruct.n
      ? this.generateTwapOrderPart({ ...args, index })
      : null;
  }

  private calculateValidTo(
    twapStruct: TwapStruct,
    executionDate: Date,
    index: bigint,
  ): bigint {
    const startTime = BigInt(Math.ceil(executionDate.getTime() / 1_000));
    const partDuration =
      twapStruct.span === 0n ? twapStruct.t : twapStruct.span;
    return startTime + index * twapStruct.t + partDuration - 1n;
  }
}

@Module({
  imports: [TransactionFinderModule],
  providers: [ComposableCowDecoder, TwapOrderHelper],
  exports: [TwapOrderHelper],
})
export class TwapOrderHelperModule {}
