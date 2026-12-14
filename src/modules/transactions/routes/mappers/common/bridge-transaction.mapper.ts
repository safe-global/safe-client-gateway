// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IBridgeRepository } from '#/modules/bridge/domain/bridge.repository.interface';
import { LiFiDecoder } from '#/modules/bridge/domain/contracts/decoders/lifi-decoder.helper';
import { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { Token } from '#/modules/tokens/domain/entities/token.entity';
import { ITokenRepository } from '#/modules/tokens/domain/token.repository.interface';
import {
  BridgeAndSwapTransactionInfo,
  SwapTransactionInfo,
} from '#/modules/transactions/routes/entities/bridge/bridge-info.entity';
import { BridgeFee } from '#/modules/transactions/routes/entities/bridge/fees.entity';
import { TokenInfo } from '#/modules/transactions/routes/entities/swaps/token-info.entity';
import type { AddressLookups } from '#/routes/common/address-info/address-lookups';
import { NULL_ADDRESS } from '#/routes/common/constants';

@Injectable()
export class BridgeTransactionMapper {
  constructor(
    private readonly liFiDecoder: LiFiDecoder,
    @Inject(ITokenRepository)
    private readonly tokenRepository: ITokenRepository,
    @Inject(IBridgeRepository)
    private readonly bridgeRepository: IBridgeRepository,
    @Inject(IChainsRepository)
    private readonly chainsRepository: IChainsRepository,
  ) {}

  public async mapSwap(args: {
    addressLookups: AddressLookups;
    data: Address;
    executionDate: Date | null;
    chainId: string;
    safeAddress: Address;
  }): Promise<SwapTransactionInfo> {
    const decoded = this.liFiDecoder.decodeSwap(args.data);

    const [status, fromToken, toToken] = await Promise.all([
      args.executionDate
        ? this.bridgeRepository.getStatus({
            fromChain: args.chainId,
            txHash: decoded.transactionId,
            toChain: args.chainId,
          })
        : null,
      this._getTokenInfo({
        tokenAddress: decoded.fromToken,
        chainId: args.chainId,
      }),
      this._getTokenInfo({
        tokenAddress: decoded.toToken,
        chainId: args.chainId,
      }),
    ]);

    const recipient = await args.addressLookups.getOrDefault(
      status?.toAddress ?? decoded.toAddress,
      ['CONTRACT'],
    );
    const done = status?.status === 'DONE' ? status : null;

    return new SwapTransactionInfo({
      recipient,
      fees: decoded.fees
        ? new BridgeFee({
            tokenAddress: decoded.fees.tokenAddress,
            integratorFee: decoded.fees.integratorFee.toString(),
            lifiFee: decoded.fees.lifiFee.toString(),
          })
        : null,
      fromToken,
      fromAmount: decoded.fromAmount.toString(),
      toToken,
      toAmount: done
        ? (done.receiving.amount ?? '0')
        : decoded.toAmount.toString(),
      lifiExplorerUrl: done?.lifiExplorerLink ?? null,
    });
  }

  public async mapSwapAndBridge(args: {
    addressLookups: AddressLookups;
    chainId: string;
    data: Address;
    executionDate: Date | null;
    safeAddress: Address;
  }): Promise<BridgeAndSwapTransactionInfo | null> {
    const decoded = this.liFiDecoder.decodeBridgeAndMaybeSwap(args.data);

    const [fromToken, status] = await Promise.all([
      this._getTokenInfo({
        tokenAddress: decoded.fromToken,
        chainId: args.chainId,
      }),
      args.executionDate
        ? this.bridgeRepository.getStatus({
            txHash: decoded.transactionId,
            fromChain: args.chainId,
          })
        : null,
    ]);
    const recipient = await args.addressLookups
      .forChain(decoded.toChain.toString())
      .getOrDefault(status?.toAddress ?? decoded.toAddress, ['CONTRACT']);
    const done = status?.status === 'DONE' ? status : null;
    const token = done?.receiving.token;

    return new BridgeAndSwapTransactionInfo({
      fromToken: new TokenInfo({
        ...fromToken,
        trusted: true,
      }),
      recipient,
      fromAmount: decoded.fromAmount.toString(),
      toChain: decoded.toChain.toString(),
      status: status?.status ?? 'AWAITING_EXECUTION',
      substatus: status?.substatus ?? 'AWAITING_EXECUTION',
      explorerUrl: done?.lifiExplorerLink ?? null,
      toAmount: done ? (done.receiving.amount ?? '0') : null,
      fees: decoded.fees
        ? new BridgeFee({
            tokenAddress: decoded.fees.tokenAddress,
            integratorFee: decoded.fees.integratorFee.toString(),
            lifiFee: decoded.fees.lifiFee.toString(),
          })
        : null,
      toToken: token
        ? new TokenInfo({
            address: token.address,
            decimals: token.decimals,
            logoUri: token.logoURI,
            name: token.name,
            symbol: token.symbol,
            trusted: true,
          })
        : null,
    });
  }

  private async _getTokenInfo(args: {
    tokenAddress: Address;
    chainId: string;
  }): Promise<Token> {
    const isNativeCoin = args.tokenAddress === NULL_ADDRESS;
    if (isNativeCoin) {
      const { nativeCurrency } = await this.chainsRepository.getChain(
        args.chainId,
      );
      return {
        type: 'NATIVE_TOKEN' as const,
        address: NULL_ADDRESS as Address,
        decimals: nativeCurrency.decimals,
        logoUri: nativeCurrency.logoUri,
        name: nativeCurrency.name,
        symbol: nativeCurrency.symbol,
        trusted: true,
      };
    }
    return this.tokenRepository.getToken({
      chainId: args.chainId,
      address: args.tokenAddress,
    });
  }
}
