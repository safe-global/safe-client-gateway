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
import { estimateGas } from 'viem/actions';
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
  private static readonly MAX_LOGGED_REASON_LENGTH = 200;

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
      const nonce = this.isRecovery(args)
        ? null
        : await this.getNonce(client, args.safe, signal);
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
      this.logDenied(
        args,
        `estimated gas ${gas} exceeds the maximum of ${args.maxGasLimit}`,
      );
      throw new ExceedsMaxGasLimitError(gas, args.maxGasLimit);
    }
  }

  private async estimateGas(
    client: PublicClient,
    args: { to: Address; data: Hex },
  ): Promise<bigint> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    // Unlike `call`, `estimateGas` takes no signal.
    const request = ((body: never) =>
      client.request(body, { signal })) as PublicClient['request'];
    return await estimateGas(
      { ...client, request },
      { to: args.to, data: args.data },
    );
  }

  /** Only a recovery goes to a module, neither the Safe nor a MultiSend. */
  private isRecovery(args: { safe: Address; to: Address; data: Hex }): boolean {
    return (
      args.to !== args.safe &&
      !this.relayTransactionHelper.isMultiSend(args.data)
    );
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
    if (result.data !== undefined) {
      this.assertSucceeded(result.data, safeTxHash);
      return;
    }
    // A MultiSend, already known to be official, returns nothing.
    if (this.relayTransactionHelper.isMultiSend(data)) {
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

  /** A Safe can catch the failure of its transaction and return `false`. */
  private assertSucceeded(data: Hex, safeTxHash?: Hex): void {
    const isSuccess = decodeFunctionResult({
      abi: safeAbi,
      functionName: 'execTransaction',
      data,
    });
    if (!isSuccess) {
      throw new RelaySimulationFailedError(
        safeTxHash,
        'Safe transaction fails',
      );
    }
  }

  private toDenial(
    args: { chainId: string; to: Address; safeTxHash?: Hex },
    error: unknown,
  ): RelaySimulationFailedError | RelayVerificationUnavailableError {
    const denial = this.toSimulationFailure(args.safeTxHash, error);
    const reason =
      denial?.reason?.slice(0, SafeCallVerifier.MAX_LOGGED_REASON_LENGTH) ??
      SafeCallVerifier.describe(error);
    this.logDenied(args, reason);
    return denial ?? new RelayVerificationUnavailableError();
  }

  private logDenied(
    args: { chainId: string; to: Address },
    reason: string,
  ): void {
    this.loggingService.warn({
      type: LogType.TxRelayEligibility,
      message: `sponsored relay denied for ${args.to} on chain ${args.chainId}: ${reason}`,
    });
  }

  /** Without any message: it can include the RPC URL and the calldata. */
  private static describe(error: unknown): string {
    const { name } = asError(error);
    if (!(error instanceof BaseError)) {
      return name;
    }
    const cause = asError(
      error.walk(
        (wrapped) =>
          wrapped instanceof BaseError && !(wrapped.cause instanceof BaseError),
      ),
    ).name;
    const response = error.walk(
      (wrapped) =>
        (wrapped as { status?: number } | null)?.status !== undefined,
    ) as { status?: number } | null;
    return `${name}, cause ${cause}, status ${response?.status ?? 'none'}`;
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
