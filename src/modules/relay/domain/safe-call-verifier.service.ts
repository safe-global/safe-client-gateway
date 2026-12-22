// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import {
  type Address,
  BaseError,
  decodeFunctionResult,
  ExecutionRevertedError,
  encodeFunctionData,
  type Hex,
  type PublicClient,
} from 'viem';
import safeAbi from '#/abis/safe/v1.4.1/Safe.abi';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { DelayModifierAbi } from '#/modules/relay/domain/contracts/decoders/delay-modifier-decoder.helper';
import type { SafeCallAuthorization } from '#/modules/relay/domain/entities/safe-call-authorization.entity';
import { ExceedsMaxGasLimitError } from '#/modules/relay/domain/errors/exceeds-max-gas-limit';
import { RelaySimulationFailedError } from '#/modules/relay/domain/errors/relay-simulation-failed.error';
import { RelayVerificationUnavailableError } from '#/modules/relay/domain/errors/relay-verification-unavailable.error';
import { RelayTransactionHelper } from '#/modules/relay/domain/relay-transaction-helper';

/**
 * Verifies that a call on an existing Safe carries its owners' authorization,
 * before the call spends the Safe's allowance. The contracts decide: they
 * revert on missing or invalid signatures, a used nonce, or a recovery that is
 * not due. The chain also decides how much gas a call needs.
 */
@Injectable()
export class SafeCallVerifier {
  private readonly timeoutMs: number;

  constructor(
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    @Inject(IBlockchainApiManager)
    private readonly blockchainApiManager: IBlockchainApiManager,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
    private readonly relayTransactionHelper: RelayTransactionHelper,
  ) {
    this.timeoutMs = configurationService.getOrThrow(
      'relay.sponsorship.verificationTimeoutMs',
    );
  }

  /**
   * @throws RelaySimulationFailedError when the call reverts, or does nothing.
   * @throws RelayVerificationUnavailableError when the chain can't be read.
   */
  async verify(args: {
    chainId: string;
    safe: Address;
    to: Address;
    data: Hex;
    safeTxHash?: Hex;
  }): Promise<SafeCallAuthorization> {
    // Uncached: a cached result could predate the Safe's last nonce.
    const client = await this.blockchainApiManager.getUncachedApi({
      chainId: args.chainId,
    });
    const signal = AbortSignal.timeout(this.timeoutMs);
    try {
      // Read first: at worst a call is held under an earlier nonce, never under a later one.
      const nonce = await this.getNonce(client, args.safe, signal);
      await this.assertExecutes(client, args, signal);
      return { safe: args.safe, nonce };
    } catch (error) {
      throw this.toDenial(args, error);
    }
  }

  /**
   * Checks what the chain estimates for the exact call, whatever the client
   * declares. It does not limit the execution: the relay provider takes no gas
   * limit and sets its own.
   *
   * @throws ExceedsMaxGasLimitError when the call needs more than `maxGasLimit`.
   * @throws RelaySimulationFailedError when the call reverts.
   * @throws RelayVerificationUnavailableError when the chain gives no estimate.
   */
  async assertWithinGasLimit(args: {
    chainId: string;
    to: Address;
    data: Hex;
    maxGasLimit: bigint;
    safeTxHash?: Hex;
  }): Promise<void> {
    const client = await this.blockchainApiManager.getUncachedApi({
      chainId: args.chainId,
    });
    const gas = await this.estimateGas(client, args).catch((error: unknown) => {
      throw this.toDenial(args, error);
    });
    if (gas > args.maxGasLimit) {
      throw new ExceedsMaxGasLimitError(gas, args.maxGasLimit);
    }
  }

  private async estimateGas(
    client: PublicClient,
    args: { to: Address; data: Hex },
  ): Promise<bigint> {
    // Unlike `call`, `estimateGas` takes no signal.
    const signal = AbortSignal.timeout(this.timeoutMs);
    const timeout = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(asError(signal.reason)), {
        once: true,
      });
    });
    return await Promise.race([
      client.estimateGas({ to: args.to, data: args.data }),
      timeout,
    ]);
  }

  private async getNonce(
    client: PublicClient,
    safe: Address,
    signal: AbortSignal,
  ): Promise<bigint> {
    const result = await client.call({
      to: safe,
      data: encodeFunctionData({ abi: safeAbi, functionName: 'nonce' }),
      requestOptions: { signal },
    });
    return decodeFunctionResult({
      abi: safeAbi,
      functionName: 'nonce',
      data: result.data ?? '0x',
    });
  }

  private async assertExecutes(
    client: PublicClient,
    args: { to: Address; data: Hex; safeTxHash?: Hex },
    signal: AbortSignal,
  ): Promise<void> {
    const { to, data, safeTxHash } = args;
    // No `account`: the zero address can never be an owner or a module, so
    // the call only succeeds on the authorization it carries.
    const result = await client.call({ to, data, requestOptions: { signal } });
    // A MultiSend, already known to be official, returns nothing.
    if (
      result.data !== undefined ||
      this.relayTransactionHelper.isMultiSend(data)
    ) {
      return;
    }
    // So does a due recovery, but also a module that ignores the call.
    const cooldown = await client.call({
      to,
      data: encodeFunctionData({
        abi: DelayModifierAbi,
        functionName: 'txCooldown',
      }),
      requestOptions: { signal },
    });
    if (cooldown.data === undefined) {
      throw new RelaySimulationFailedError(safeTxHash, 'Call has no effect');
    }
  }

  private toDenial(
    args: { chainId: string; to: Address; safeTxHash?: Hex },
    error: unknown,
  ): RelaySimulationFailedError | RelayVerificationUnavailableError {
    const denial = this.toSimulationFailure(args.safeTxHash, error);
    this.loggingService.warn({
      type: LogType.TxRelayEligibility,
      // The error's name only: its message can include the RPC URL and the calldata.
      message: `sponsored relay denied for ${args.to} on chain ${args.chainId}: ${denial?.reason ?? asError(error).name}`,
    });
    return denial ?? new RelayVerificationUnavailableError();
  }

  /** `null` when the error does not tell whether the call would execute. */
  private toSimulationFailure(
    safeTxHash: Hex | undefined,
    error: unknown,
  ): RelaySimulationFailedError | null {
    if (error instanceof RelaySimulationFailedError) {
      return error;
    }
    const revert =
      error instanceof BaseError
        ? error.walk((cause) => cause instanceof ExecutionRevertedError)
        : null;
    return revert instanceof ExecutionRevertedError
      ? new RelaySimulationFailedError(safeTxHash, revert.shortMessage)
      : null;
  }
}
