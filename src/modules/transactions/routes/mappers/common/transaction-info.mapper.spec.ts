// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { ILoggingService } from '#/logging/logging.interface';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import type { TransactionInfo } from '#/modules/transactions/routes/entities/transaction-info.entity';
import type {
  VaultDepositTransactionInfo,
  VaultRedeemTransactionInfo,
} from '#/modules/transactions/routes/entities/vaults/vault-transaction-info.entity';
import type { KilnNativeStakingHelper } from '#/modules/transactions/routes/helpers/kiln-native-staking.helper';
import type { KilnVaultHelper } from '#/modules/transactions/routes/helpers/kiln-vault.helper';
import type { LiFiHelper } from '#/modules/transactions/routes/helpers/lifi-helper';
import type { SwapOrderHelper } from '#/modules/transactions/routes/helpers/swap-order.helper';
import type { TwapOrderHelper } from '#/modules/transactions/routes/helpers/twap-order.helper';
import type { BridgeTransactionMapper } from '#/modules/transactions/routes/mappers/common/bridge-transaction.mapper';
import type { CustomTransactionMapper } from '#/modules/transactions/routes/mappers/common/custom-transaction.mapper';
import type { DataDecodedParamHelper } from '#/modules/transactions/routes/mappers/common/data-decoded-param.helper';
import type { Erc20TransferMapper } from '#/modules/transactions/routes/mappers/common/erc20-transfer.mapper';
import type { Erc721TransferMapper } from '#/modules/transactions/routes/mappers/common/erc721-transfer.mapper';
import type { HumanDescriptionMapper } from '#/modules/transactions/routes/mappers/common/human-description.mapper';
import type { NativeCoinTransferMapper } from '#/modules/transactions/routes/mappers/common/native-coin-transfer.mapper';
import type { NativeStakingMapper } from '#/modules/transactions/routes/mappers/common/native-staking.mapper';
import type { SettingsChangeMapper } from '#/modules/transactions/routes/mappers/common/settings-change.mapper';
import type { SwapOrderMapper } from '#/modules/transactions/routes/mappers/common/swap-order.mapper';
import { MultisigTransactionInfoMapper } from '#/modules/transactions/routes/mappers/common/transaction-info.mapper';
import type { TwapOrderMapper } from '#/modules/transactions/routes/mappers/common/twap-order.mapper';
import type { VaultTransactionMapper } from '#/modules/transactions/routes/mappers/common/vault-transaction.mapper';
import type { AddressLookups } from '#/routes/common/address-info/address-lookups';

const mockLoggingService = {
  warn: vi.fn(),
  error: vi.fn(),
} as unknown as MockedObject<ILoggingService>;

const mockLiFiHelper = {
  getSwapTransaction: vi.fn(),
  getSwapAndBridgeTransaction: vi.fn(),
} as unknown as MockedObject<LiFiHelper>;

const mockSwapOrderHelper = {
  findSwapOrder: vi.fn(),
} as unknown as MockedObject<SwapOrderHelper>;

const mockTwapOrderHelper = {
  findTwapOrder: vi.fn(),
} as unknown as MockedObject<TwapOrderHelper>;

const mockKilnNativeStakingHelper = {
  findDepositTransaction: vi.fn(),
  findValidatorsExitTransaction: vi.fn(),
  findWithdrawTransaction: vi.fn(),
} as unknown as MockedObject<KilnNativeStakingHelper>;

const mockKilnVaultHelper = {
  getVaultDepositTransaction: vi.fn(),
  getVaultRedeemOrWithdrawTransaction: vi.fn(),
} as unknown as MockedObject<KilnVaultHelper>;

const mockVaultTransactionMapper = {
  mapDepositInfo: vi.fn(),
  mapRedeemInfo: vi.fn(),
} as unknown as MockedObject<VaultTransactionMapper>;

const mockCustomTransactionMapper = {
  mapCustomTransaction: vi.fn(),
} as unknown as MockedObject<CustomTransactionMapper>;

const mockHumanDescriptionMapper = {
  mapHumanDescription: vi.fn(),
} as unknown as MockedObject<HumanDescriptionMapper>;

describe('MultisigTransactionInfoMapper', () => {
  const chainId = faker.string.numeric();
  const addressLookups = {} as AddressLookups;
  const transaction = multisigTransactionBuilder()
    .with('data', faker.string.hexadecimal({ length: 72 }) as `0x${string}`)
    .with(
      'value',
      faker.string.numeric({ length: 18, allowLeadingZeros: false }),
    )
    .build();
  const vaultCall = {
    to: getAddress(faker.finance.ethereumAddress()),
    data: faker.string.hexadecimal({ length: 72 }) as `0x${string}`,
    assets: faker.number.int({ min: 1 }),
  };
  let target: MultisigTransactionInfoMapper;

  beforeEach(() => {
    vi.resetAllMocks();
    target = new MultisigTransactionInfoMapper(
      mockLoggingService,
      {} as BridgeTransactionMapper,
      {} as DataDecodedParamHelper,
      mockCustomTransactionMapper,
      {} as SettingsChangeMapper,
      mockLiFiHelper,
      {} as NativeCoinTransferMapper,
      {} as Erc20TransferMapper,
      {} as Erc721TransferMapper,
      mockHumanDescriptionMapper,
      {} as SwapOrderMapper,
      mockSwapOrderHelper,
      {} as TwapOrderMapper,
      mockTwapOrderHelper,
      mockKilnNativeStakingHelper,
      mockKilnVaultHelper,
      {} as NativeStakingMapper,
      mockVaultTransactionMapper,
    );
  });

  function mapTransactionInfo(): Promise<TransactionInfo> {
    return target.mapTransactionInfo(
      chainId,
      transaction,
      null,
      addressLookups,
      null,
    );
  }

  it('maps a vault deposit', async () => {
    const depositInfo = {
      type: 'VaultDeposit',
    } as VaultDepositTransactionInfo;
    mockKilnVaultHelper.getVaultDepositTransaction.mockReturnValue(vaultCall);
    mockVaultTransactionMapper.mapDepositInfo.mockResolvedValue(depositInfo);

    await expect(mapTransactionInfo()).resolves.toBe(depositInfo);

    expect(mockVaultTransactionMapper.mapDepositInfo).toHaveBeenCalledWith({
      chainId,
      to: vaultCall.to,
      assets: vaultCall.assets,
      data: vaultCall.data,
      safeAddress: transaction.safe,
    });
    expect(
      mockKilnVaultHelper.getVaultRedeemOrWithdrawTransaction,
    ).not.toHaveBeenCalled();
  });

  it('maps a vault redeem when the transaction is not a deposit', async () => {
    const redeemInfo = { type: 'VaultRedeem' } as VaultRedeemTransactionInfo;
    mockKilnVaultHelper.getVaultRedeemOrWithdrawTransaction.mockReturnValue(
      vaultCall,
    );
    mockVaultTransactionMapper.mapRedeemInfo.mockResolvedValue(redeemInfo);

    await expect(mapTransactionInfo()).resolves.toBe(redeemInfo);

    expect(mockVaultTransactionMapper.mapRedeemInfo).toHaveBeenCalledWith({
      chainId,
      to: vaultCall.to,
      assets: vaultCall.assets,
      data: vaultCall.data,
      safeAddress: transaction.safe,
    });
  });

  it('warns and falls back to a custom transaction when the vault deposit cannot be mapped', async () => {
    const error = new Error(faker.lorem.sentence());
    const customInfo = { type: 'Custom' } as TransactionInfo;
    mockKilnVaultHelper.getVaultDepositTransaction.mockReturnValue(vaultCall);
    mockVaultTransactionMapper.mapDepositInfo.mockRejectedValue(error);
    mockCustomTransactionMapper.mapCustomTransaction.mockResolvedValue(
      customInfo as Awaited<
        ReturnType<CustomTransactionMapper['mapCustomTransaction']>
      >,
    );

    await expect(mapTransactionInfo()).resolves.toBe(customInfo);

    expect(mockLoggingService.warn).toHaveBeenCalledWith(error);
    expect(mockCustomTransactionMapper.mapCustomTransaction).toHaveBeenCalled();
  });
});
