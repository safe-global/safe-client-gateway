// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Address } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import type {
  BaseDataDecoded,
  DataDecoded,
} from '#/modules/data-decoder/domain/v2/entities/data-decoded.entity';
import type { ModuleTransaction } from '#/modules/safe/domain/entities/module-transaction.entity';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type {
  BridgeAndSwapTransactionInfo,
  SwapTransactionInfo,
} from '#/modules/transactions/routes/entities/bridge/bridge-info.entity';
import { SettingsChangeTransaction } from '#/modules/transactions/routes/entities/settings-change-transaction.entity';
import type { NativeStakingDepositTransactionInfo } from '#/modules/transactions/routes/entities/staking/native-staking-deposit-info.entity';
import type { NativeStakingValidatorsExitTransactionInfo } from '#/modules/transactions/routes/entities/staking/native-staking-validators-exit-info.entity';
import type { NativeStakingWithdrawTransactionInfo } from '#/modules/transactions/routes/entities/staking/native-staking-withdraw-info.entity';
import type { SwapOrderTransactionInfo } from '#/modules/transactions/routes/entities/swaps/swap-order-info.entity';
import type { TwapOrderTransactionInfo } from '#/modules/transactions/routes/entities/swaps/twap-order-info.entity';
import type { TransactionInfo } from '#/modules/transactions/routes/entities/transaction-info.entity';
import type {
  VaultDepositTransactionInfo,
  VaultRedeemTransactionInfo,
} from '#/modules/transactions/routes/entities/vaults/vault-transaction-info.entity';
import { KilnNativeStakingHelper } from '#/modules/transactions/routes/helpers/kiln-native-staking.helper';
import { KilnVaultHelper } from '#/modules/transactions/routes/helpers/kiln-vault.helper';
import { LiFiHelper } from '#/modules/transactions/routes/helpers/lifi-helper';
import { SwapOrderHelper } from '#/modules/transactions/routes/helpers/swap-order.helper';
import { TwapOrderHelper } from '#/modules/transactions/routes/helpers/twap-order.helper';
import { BridgeTransactionMapper } from '#/modules/transactions/routes/mappers/common/bridge-transaction.mapper';
import { CustomTransactionMapper } from '#/modules/transactions/routes/mappers/common/custom-transaction.mapper';
import { DataDecodedParamHelper } from '#/modules/transactions/routes/mappers/common/data-decoded-param.helper';
import { Erc20TransferMapper } from '#/modules/transactions/routes/mappers/common/erc20-transfer.mapper';
import { Erc721TransferMapper } from '#/modules/transactions/routes/mappers/common/erc721-transfer.mapper';
import { HumanDescriptionMapper } from '#/modules/transactions/routes/mappers/common/human-description.mapper';
import { NativeCoinTransferMapper } from '#/modules/transactions/routes/mappers/common/native-coin-transfer.mapper';
import { NativeStakingMapper } from '#/modules/transactions/routes/mappers/common/native-staking.mapper';
import { SettingsChangeMapper } from '#/modules/transactions/routes/mappers/common/settings-change.mapper';
import { SwapOrderMapper } from '#/modules/transactions/routes/mappers/common/swap-order.mapper';
import { TwapOrderMapper } from '#/modules/transactions/routes/mappers/common/twap-order.mapper';
import { VaultTransactionMapper } from '#/modules/transactions/routes/mappers/common/vault-transaction.mapper';
import type { AddressLookups } from '#/routes/common/address-info/address-lookups';

@Injectable()
export class MultisigTransactionInfoMapper {
  private readonly isVaultTransactionsMappingEnabled: boolean;
  private readonly isLifiTransactionsMappingEnabled: boolean;
  private readonly TRANSFER_METHOD = 'transfer';
  private readonly TRANSFER_FROM_METHOD = 'transferFrom';
  private readonly SAFE_TRANSFER_FROM_METHOD = 'safeTransferFrom';

  private readonly ERC20_TRANSFER_METHODS = [
    this.TRANSFER_METHOD,
    this.TRANSFER_FROM_METHOD,
  ];

  private readonly ERC721_TRANSFER_METHODS = [
    this.TRANSFER_METHOD,
    this.TRANSFER_FROM_METHOD,
    this.SAFE_TRANSFER_FROM_METHOD,
  ];

  constructor(
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly bridgeTransactionMapper: BridgeTransactionMapper,
    private readonly dataDecodedParamHelper: DataDecodedParamHelper,
    private readonly customTransactionMapper: CustomTransactionMapper,
    private readonly settingsChangeMapper: SettingsChangeMapper,
    private readonly liFiHelper: LiFiHelper,
    private readonly nativeCoinTransferMapper: NativeCoinTransferMapper,
    private readonly erc20TransferMapper: Erc20TransferMapper,
    private readonly erc721TransferMapper: Erc721TransferMapper,
    private readonly humanDescriptionMapper: HumanDescriptionMapper,
    private readonly swapOrderMapper: SwapOrderMapper,
    private readonly swapOrderHelper: SwapOrderHelper,
    private readonly twapOrderMapper: TwapOrderMapper,
    private readonly twapOrderHelper: TwapOrderHelper,
    private readonly kilnNativeStakingHelper: KilnNativeStakingHelper,
    private readonly kilnVaultHelper: KilnVaultHelper,
    private readonly nativeStakingMapper: NativeStakingMapper,
    private readonly vaultTransactionMapper: VaultTransactionMapper,
  ) {
    this.isVaultTransactionsMappingEnabled =
      this.configurationService.getOrThrow('features.vaultTransactionsMapping');
    this.isLifiTransactionsMappingEnabled =
      this.configurationService.getOrThrow('features.lifiTransactionsMapping');
  }

  /**
   * @param queuedSafe - the Safe of a queued transaction or a preview, else
   *   null. A removed guard is known only from the current Safe state.
   */
  async mapTransactionInfo(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
    dataDecoded: DataDecoded | null,
    addressLookups: AddressLookups,
    queuedSafe: Safe | null,
  ): Promise<TransactionInfo> {
    const value = Number(transaction?.value) || 0;
    const dataByteLength = transaction.data
      ? Buffer.byteLength(transaction.data)
      : 0;

    const dataSize =
      dataByteLength >= 2 ? Math.floor((dataByteLength - 2) / 2) : 0;

    const humanDescription =
      await this.humanDescriptionMapper.mapHumanDescription(
        transaction,
        chainId,
        addressLookups,
      );

    if (this.isLifiTransactionsMappingEnabled) {
      try {
        const swap = await this.mapSwap({
          addressLookups,
          chainId,
          transaction,
        });
        if (swap) {
          return swap;
        }

        const swapAndBridge = await this.mapSwapAndBridge({
          addressLookups,
          chainId,
          transaction,
        });
        if (swapAndBridge) {
          return swapAndBridge;
        }
      } catch (error: unknown) {
        if (error instanceof NotFoundException) {
          this.loggingService.warn(error);
        } else {
          this.loggingService.error(error);
        }
      }
    }

    const swapOrder: SwapOrderTransactionInfo | null = await this.mapSwapOrder(
      chainId,
      transaction,
    );
    // If the transaction is a swap order, we return it immediately
    if (swapOrder) {
      return swapOrder;
    }

    // If the transaction is a TWAP order, we return it immediately
    const twapOrder = await this.mapTwapOrder(chainId, transaction);
    if (twapOrder) {
      return twapOrder;
    }

    const nativeStakingDeposit = await this.mapNativeStakingDeposit(
      chainId,
      transaction,
    );
    // If the transaction is a native staking deposit, we return it immediately
    if (nativeStakingDeposit) {
      return nativeStakingDeposit;
    }

    const nativeStakingValidatorsExit =
      await this.mapNativeStakingValidatorsExit(chainId, transaction);
    // If the transaction is a native staking validators exit, we return it immediately
    if (nativeStakingValidatorsExit) {
      return nativeStakingValidatorsExit;
    }

    const nativeStakingWithdraw = await this.mapNativeStakingWithdraw(
      chainId,
      transaction,
    );
    // If the transaction is a native staking withdraw, we return it immediately
    if (nativeStakingWithdraw) {
      return nativeStakingWithdraw;
    }

    if (this.isVaultTransactionsMappingEnabled) {
      const vaultDeposit = await this.mapVaultDeposit({
        chainId,
        transaction,
      });
      // If the transaction is a vault deposit, we return it immediately
      if (vaultDeposit) {
        return vaultDeposit;
      }

      const vaultRedeem = await this.mapVaultRedeem({
        chainId,
        transaction,
      });
      // If the transaction is a vault redeem, we return it immediately
      if (vaultRedeem) {
        return vaultRedeem;
      }
    }

    if (this.isCustomTransaction(value, dataSize, transaction.operation)) {
      return await this.customTransactionMapper.mapCustomTransaction(
        transaction,
        dataSize,
        addressLookups,
        humanDescription,
        dataDecoded,
      );
    }

    if (this.isNativeCoinTransfer(value, dataSize)) {
      return this.nativeCoinTransferMapper.mapNativeCoinTransfer(
        addressLookups,
        transaction,
        humanDescription,
      );
    }

    if (this.isSettingsChange(transaction, value, dataSize, dataDecoded)) {
      const settingsInfo = await this.settingsChangeMapper.mapSettingsChange(
        addressLookups,
        dataDecoded,
        queuedSafe,
      );

      if (!dataDecoded) {
        throw new Error(
          `Data decoded is null. txHash=${transaction.transactionHash}`,
        );
      }

      return new SettingsChangeTransaction(
        dataDecoded,
        settingsInfo,
        humanDescription,
      );
    }

    if (this.isValidTokenTransfer(transaction.safe, dataDecoded)) {
      const token = await addressLookups
        .getToken(transaction.to)
        .catch(() => null);

      switch (token?.type) {
        case 'ERC20':
          return this.erc20TransferMapper.mapErc20Transfer(
            token,
            addressLookups,
            transaction,
            humanDescription,
            dataDecoded,
          );
        case 'ERC721':
          return this.erc721TransferMapper.mapErc721Transfer(
            token,
            addressLookups,
            transaction,
            humanDescription,
            dataDecoded,
          );
      }
    }

    return this.customTransactionMapper.mapCustomTransaction(
      transaction,
      dataSize,
      addressLookups,
      humanDescription,
      dataDecoded,
    );
  }

  private async mapSwap(args: {
    addressLookups: AddressLookups;
    chainId: string;
    transaction: MultisigTransaction | ModuleTransaction;
  }): Promise<SwapTransactionInfo | null> {
    const transaction = await this.liFiHelper.getSwapTransaction(args);
    if (!transaction) {
      return null;
    }

    try {
      return await this.bridgeTransactionMapper.mapSwap({
        addressLookups: args.addressLookups,
        data: transaction.data,
        executionDate: args.transaction.executionDate,
        chainId: args.chainId,
        safeAddress: args.transaction.safe,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private async mapSwapAndBridge(args: {
    addressLookups: AddressLookups;
    chainId: string;
    transaction: MultisigTransaction | ModuleTransaction;
  }): Promise<BridgeAndSwapTransactionInfo | null> {
    const transaction = await this.liFiHelper.getSwapAndBridgeTransaction(args);
    if (!transaction) {
      return null;
    }

    try {
      return this.bridgeTransactionMapper.mapSwapAndBridge({
        addressLookups: args.addressLookups,
        chainId: args.chainId,
        data: transaction.data,
        executionDate: args.transaction.executionDate,
        safeAddress: args.transaction.safe,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  /**
   * Maps a swap order transaction.
   * If the transaction is not a swap order, it returns null.
   *
   * @param chainId
   * @param transaction
   * @private
   */
  private async mapSwapOrder(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
  ): Promise<SwapOrderTransactionInfo | null> {
    if (!transaction?.data) {
      return null;
    }

    const orderCalls = this.swapOrderHelper.findSwapOrder({
      chainId,
      safeAddress: transaction.safe,
      transaction: {
        to: transaction.to,
        value: transaction.value,
        data: transaction.data,
        operation: transaction.operation,
      },
    });

    if (!orderCalls) {
      return null;
    }

    try {
      return await this.swapOrderMapper.mapSwapOrder(chainId, orderCalls);
    } catch (error) {
      // The transaction is a swap order, but we couldn't decode it successfully.
      this.loggingService.warn(error);
      return null;
    }
  }

  /**
   * Maps a TWAP order transaction.
   * If the transaction is not a TWAP order, it returns null.
   *
   * @param chainId - chain ID of the transaction
   * @param transaction - transaction to map
   * @returns mapped {@link TwapOrderTransactionInfo} or null if none found
   */
  private async mapTwapOrder(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
  ): Promise<TwapOrderTransactionInfo | null> {
    if (!transaction?.data) {
      return null;
    }

    const orderData = this.twapOrderHelper.findTwapOrder({
      to: transaction.to,
      data: transaction.data,
    });

    if (!orderData) {
      return null;
    }

    try {
      return await this.twapOrderMapper.mapTwapOrder(
        chainId,
        transaction.safe,
        {
          data: orderData,
          executionDate: transaction.executionDate,
        },
      );
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  /**
   * Maps a native staking `deposit` transaction.
   * If the transaction is not to an official deployment, it returns null.
   *
   * @param chainId - chain ID of the transaction
   * @param transaction - transaction to map
   * @returns mapped {@link NativeStakingDepositTransactionInfo} or null if none found
   */
  private async mapNativeStakingDeposit(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
  ): Promise<NativeStakingDepositTransactionInfo | null> {
    if (!(transaction?.data && transaction.value)) {
      return null;
    }

    const nativeStakingDepositTransaction =
      this.kilnNativeStakingHelper.findDepositTransaction({
        to: transaction.to,
        data: transaction.data,
        value: transaction.value,
      });

    if (!nativeStakingDepositTransaction?.to) {
      return null;
    }

    try {
      return await this.nativeStakingMapper.mapDepositInfo({
        chainId,
        to: nativeStakingDepositTransaction.to,
        value: nativeStakingDepositTransaction.value,
        txHash: transaction.transactionHash,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private async mapNativeStakingValidatorsExit(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
  ): Promise<NativeStakingValidatorsExitTransactionInfo | null> {
    if (!(transaction?.data && transaction.value)) {
      return null;
    }

    const nativeStakingValidatorsExitTransaction =
      this.kilnNativeStakingHelper.findValidatorsExitTransaction({
        to: transaction.to,
        data: transaction.data,
        value: transaction.value,
      });

    if (!nativeStakingValidatorsExitTransaction?.to) {
      return null;
    }

    try {
      return await this.nativeStakingMapper.mapValidatorsExitInfo({
        chainId,
        safeAddress: transaction.safe,
        to: nativeStakingValidatorsExitTransaction.to,
        data: nativeStakingValidatorsExitTransaction.data,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private async mapVaultDeposit(args: {
    chainId: string;
    transaction: MultisigTransaction | ModuleTransaction;
  }): Promise<VaultDepositTransactionInfo | null> {
    if (!(args.transaction?.data && args.transaction.value)) {
      return null;
    }

    const vaultDepositTransaction =
      this.kilnVaultHelper.getVaultDepositTransaction({
        to: args.transaction.to,
        data: args.transaction.data,
        value: args.transaction.value,
      });

    if (!vaultDepositTransaction?.to) {
      return null;
    }

    try {
      return await this.vaultTransactionMapper.mapDepositInfo({
        chainId: args.chainId,
        to: vaultDepositTransaction.to,
        assets: vaultDepositTransaction.assets,
        data: vaultDepositTransaction.data,
        safeAddress: args.transaction.safe,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private async mapVaultRedeem(args: {
    chainId: string;
    transaction: MultisigTransaction | ModuleTransaction;
  }): Promise<VaultRedeemTransactionInfo | null> {
    if (!(args.transaction?.data && args.transaction.value)) {
      return null;
    }

    const vaultRedeemOrWithdrawTransaction =
      this.kilnVaultHelper.getVaultRedeemOrWithdrawTransaction({
        to: args.transaction.to,
        data: args.transaction.data,
        value: args.transaction.value,
      });

    if (!vaultRedeemOrWithdrawTransaction?.to) {
      return null;
    }

    try {
      return await this.vaultTransactionMapper.mapRedeemInfo({
        chainId: args.chainId,
        to: vaultRedeemOrWithdrawTransaction.to,
        assets: vaultRedeemOrWithdrawTransaction.assets,
        data: vaultRedeemOrWithdrawTransaction.data,
        safeAddress: args.transaction.safe,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private async mapNativeStakingWithdraw(
    chainId: string,
    transaction: MultisigTransaction | ModuleTransaction,
  ): Promise<NativeStakingWithdrawTransactionInfo | null> {
    if (!(transaction?.data && transaction.value)) {
      return null;
    }

    const nativeStakingWithdrawTransaction =
      this.kilnNativeStakingHelper.findWithdrawTransaction({
        to: transaction.to,
        data: transaction.data,
        value: transaction.value,
      });

    if (!nativeStakingWithdrawTransaction?.to) {
      return null;
    }

    try {
      return await this.nativeStakingMapper.mapWithdrawInfo({
        chainId,
        safeAddress: transaction.safe,
        to: nativeStakingWithdrawTransaction.to,
        txHash: transaction.transactionHash,
        data: nativeStakingWithdrawTransaction.data,
      });
    } catch (error) {
      this.loggingService.warn(error);
      return null;
    }
  }

  private isCustomTransaction(
    value: number,
    dataSize: number,
    operation: Operation,
  ): boolean {
    return (value > 0 && dataSize > 0) || operation !== Operation.CALL;
  }

  private isNativeCoinTransfer(value: number, dataSize: number): boolean {
    return value > 0 && dataSize === 0;
  }

  private isSettingsChange(
    transaction: MultisigTransaction | ModuleTransaction,
    value: number,
    dataSize: number,
    dataDecoded: DataDecoded | null,
  ): boolean {
    const isSettingsChangeMethod: boolean = dataDecoded
      ? SettingsChangeMapper.SETTINGS_CHANGE_METHODS.includes(
          dataDecoded.method,
        )
      : false;

    return (
      value === 0 &&
      dataSize > 0 &&
      transaction.safe === transaction.to &&
      isSettingsChangeMethod
    );
  }

  public isValidTokenTransfer(
    safeAddress: Address,
    dataDecoded: BaseDataDecoded | null,
  ): boolean {
    return (
      (this.isErc20Transfer(dataDecoded) ||
        this.isErc721Transfer(dataDecoded)) &&
      this.isSafeSenderOrReceiver(safeAddress, dataDecoded)
    );
  }

  private isErc20Transfer(dataDecoded: BaseDataDecoded | null): boolean {
    return this.ERC20_TRANSFER_METHODS.some(
      (method) => method === dataDecoded?.method,
    );
  }

  private isErc721Transfer(dataDecoded: BaseDataDecoded | null): boolean {
    return this.ERC721_TRANSFER_METHODS.some(
      (method) => method === dataDecoded?.method,
    );
  }

  private isSafeSenderOrReceiver(
    safeAddress: Address,
    dataDecoded: BaseDataDecoded | null,
  ): boolean {
    if (!dataDecoded) {
      return false;
    }
    return (
      this.TRANSFER_METHOD === dataDecoded.method ||
      this.dataDecodedParamHelper.getFromParam(dataDecoded, '') ===
        safeAddress ||
      this.dataDecodedParamHelper.getToParam(dataDecoded, '') === safeAddress
    );
  }
}
