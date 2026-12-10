// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type Address,
  encodeFunctionData,
  type Hash,
  type Hex,
  isAddressEqual,
} from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { SafeSignature } from '#/domain/common/entities/safe-signature';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import {
  SafePolicyGuardAbi,
  SafePolicyGuardDecoder,
} from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { getSafePolicyGuardDeployments } from '#/modules/policies/domain/policy-deployments.constants';
import { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
  isRootApplicable,
} from '#/modules/policies/domain/utils/policy.utils';
import { configurationRoot } from '#/modules/policies/domain/utils/policy-configuration-root.utils';
import {
  decodeConfigurations,
  queuedCalls,
} from '#/modules/policies/domain/utils/queued-calls.utils';
import { PolicyConfigurationRequestErrorMessage as ErrorMessage } from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';
import {
  assertQueuedOrExecuted,
  assertSafeTxHash,
  rejectConfigurationRequest,
} from '#/modules/policies/routes/helpers/policy-configuration-request.helper';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/** The call of a Safe transaction that backs a configuration root. */
type RootCall = {
  /** `requestConfiguration(root)`, or `configureImmediately` of configurations hashing to the root. */
  kind: 'request' | 'immediate';
  guard: Address;
};

/**
 * Proves a policy configuration request is backed by a Safe transaction,
 * directly or inside a MultiSend batch, calling either
 * `requestConfiguration(root)` on the Safe's policy guard, or
 * `configureImmediately(configurations)` on a known policy guard with
 * configurations hashing to the root - a setup, where the guard is usually
 * enabled in the same batch. It is either queued, and confirmed by a current
 * owner or proposed by a proposer of one, or executed and confirmed by a
 * current owner: a request with the root still pending on the policy guard, a
 * setup successfully.
 */
@Injectable()
export class PolicyConfigurationRequestVerifier {
  private readonly isEthSignEnabled: boolean;
  private readonly indexerLagSeconds: number;

  public constructor(
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(IPolicyIndexerRepository)
    private readonly policyIndexerRepository: IPolicyIndexerRepository,
    @Inject(IDelegatesV3Repository)
    private readonly delegatesV3Repository: IDelegatesV3Repository,
    @Inject(MultiSendDecoder)
    private readonly multiSendDecoder: MultiSendDecoder,
    @Inject(SafePolicyGuardDecoder)
    private readonly safePolicyGuardDecoder: SafePolicyGuardDecoder,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.isEthSignEnabled =
      this.configurationService.getOrThrow('features.ethSign');
    this.indexerLagSeconds = this.configurationService.getOrThrow<number>(
      'policies.indexerLagSeconds',
    );
  }

  /** @throws {HttpExceptionNoLog} 422 when any check fails */
  public async verify(args: {
    safe: SafeRef;
    root: Hex;
    safeTxHash: Hash;
  }): Promise<void> {
    const [safe, transaction] = await Promise.all([
      this.safeRepository.getSafe(args.safe),
      this.getTransaction(args),
    ]);

    assertQueuedOrExecuted({ safe, transaction });
    assertSafeTxHash({ chainId: args.safe.chainId, safe, transaction });
    const call = this.assertBacksRoot({
      chainId: args.safe.chainId,
      safe,
      root: args.root,
      transaction,
    });
    await this.assertBackedByOwner({
      chainId: args.safe.chainId,
      safe,
      transaction,
    });
    if (!transaction.isExecuted) {
      return;
    }
    // An executed setup leaves no root pending on-chain: it applied at once.
    if (call.kind === 'immediate') {
      if (transaction.isSuccessful !== true) {
        throw rejectConfigurationRequest(ErrorMessage.ExecutionFailed);
      }
      return;
    }
    await this.assertRootPending({
      safe: args.safe,
      guard: call.guard,
      root: args.root,
      executionDate: transaction.executionDate,
    });
  }

  private async getTransaction(args: {
    safe: SafeRef;
    safeTxHash: Hash;
  }): Promise<MultisigTransaction> {
    try {
      return await this.safeRepository.getMultiSigTransaction({
        chainId: args.safe.chainId,
        safeTransactionHash: args.safeTxHash,
      });
    } catch (error) {
      // The Safe Queue Service path reports a transaction of another chain as an HTTP 404.
      const isNotFound =
        (error instanceof DataSourceError &&
          error.code === HttpStatus.NOT_FOUND) ||
        (error instanceof HttpException &&
          error.getStatus() === HttpStatus.NOT_FOUND);
      if (isNotFound) {
        throw rejectConfigurationRequest(ErrorMessage.UnknownTransaction);
      }
      throw error;
    }
  }

  /**
   * A `configureImmediately` setup only needs a known policy guard: it runs
   * before the guard is enabled, typically in the batch that enables it. A
   * request must target the policy guard the Safe has enabled.
   */
  private assertBacksRoot(args: {
    chainId: string;
    safe: Safe;
    root: Hex;
    transaction: MultisigTransaction;
  }): RootCall {
    const request = encodeFunctionData({
      abi: SafePolicyGuardAbi,
      functionName: 'requestConfiguration',
      args: [args.root],
    }).toLowerCase();
    const calls = queuedCalls({
      chainId: args.chainId,
      transaction: args.transaction,
      multiSendDecoder: this.multiSendDecoder,
    });
    const requests = calls.filter(({ data }) => data.toLowerCase() === request);
    const setups = calls.filter(({ data }) =>
      this.configuresRoot({ ...args, data }),
    );
    if (requests.length === 0 && setups.length === 0) {
      throw rejectConfigurationRequest(ErrorMessage.NotRequestConfiguration);
    }

    const guards = getSafePolicyGuardDeployments(args.chainId);
    const isKnownGuard = (to: Address): boolean =>
      guards.some((guard) => isAddressEqual(guard, to));

    const setup = setups.find(({ to }) => isKnownGuard(to));
    if (setup) {
      return { kind: 'immediate', guard: setup.to };
    }
    const enabled = requests.find(
      ({ to }) =>
        isKnownGuard(to) &&
        [args.safe.guard, args.safe.moduleGuard].some(
          (guard) => guard && isAddressEqual(guard, to),
        ),
    );
    if (enabled) {
      return { kind: 'request', guard: enabled.to };
    }
    throw rejectConfigurationRequest(ErrorMessage.NotSafeGuard);
  }

  /** Whether {@link args.data} is a `configureImmediately` of configurations hashing to {@link args.root}. */
  private configuresRoot(args: {
    chainId: string;
    root: Hex;
    transaction: MultisigTransaction;
    data: Hex;
  }): boolean {
    if (
      !this.safePolicyGuardDecoder.helpers.isConfigureImmediately(args.data)
    ) {
      return false;
    }
    try {
      const configurations = decodeConfigurations({
        decoder: this.safePolicyGuardDecoder,
        data: args.data,
        functionName: 'configureImmediately',
      });
      return (
        configurations !== null &&
        configurationRoot(configurations) === args.root
      );
    } catch (error) {
      this.loggingService.debug({
        message: 'Could not decode a configureImmediately call',
        chainId: args.chainId,
        safeTxHash: args.transaction.safeTxHash,
        error: asError(error).message,
      });
      return false;
    }
  }

  /**
   * A current owner confirmed the transaction, or, while it is queued, a
   * proposer of a current owner proposed it.
   */
  private async assertBackedByOwner(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
  }): Promise<void> {
    const isConfirmedByOwner = (args.transaction.confirmations ?? []).some(
      (confirmation) =>
        this.isOwnerConfirmation({
          safe: args.safe,
          safeTxHash: args.transaction.safeTxHash,
          owner: confirmation.owner,
          signature: confirmation.signature,
        }),
    );
    if (isConfirmedByOwner) {
      return;
    }
    const { proposedByDelegate } = args.transaction;
    if (
      !args.transaction.isExecuted &&
      proposedByDelegate &&
      (await this.isProposer({ ...args, address: proposedByDelegate }))
    ) {
      return;
    }
    throw rejectConfigurationRequest(ErrorMessage.NotSigned);
  }

  /**
   * An EOA or eth_sign signature is recovered here. A contract signature or
   * approved hash cannot be checked off-chain, so it is the Transaction
   * Service's validation that counts.
   */
  private isOwnerConfirmation(args: {
    safe: Safe;
    safeTxHash: Hash;
    owner: Address;
    signature: Hex | null;
  }): boolean {
    if (!args.safe.owners.some((owner) => isAddressEqual(owner, args.owner))) {
      return false;
    }
    if (!args.signature) {
      return false;
    }
    let signature: SafeSignature;
    try {
      signature = new SafeSignature({
        signature: args.signature,
        hash: args.safeTxHash,
      });
      switch (signature.signatureType) {
        case SignatureType.ContractSignature:
        case SignatureType.ApprovedHash:
          return true;
        case SignatureType.EthSign:
          return (
            this.isEthSignEnabled && isAddressEqual(signature.owner, args.owner)
          );
        case SignatureType.Eoa:
          return isAddressEqual(signature.owner, args.owner);
      }
    } catch {
      return false;
    }
  }

  /** A delegate of the Safe whose delegator is still one of its owners. */
  private async isProposer(args: {
    chainId: string;
    safe: Safe;
    address: Address;
  }): Promise<boolean> {
    const { results } = await this.delegatesV3Repository.getDelegates({
      chainId: args.chainId,
      safeAddress: args.safe.address,
      delegate: args.address,
    });
    return results.some(
      ({ delegate, delegator }) =>
        isAddressEqual(delegate, args.address) &&
        args.safe.owners.some((owner) => isAddressEqual(owner, delegator)),
    );
  }

  /**
   * The chain holds the root of an executed request as long as it can still
   * be applied: requested on the guard, neither applied, invalidated nor
   * expired. The cached state may predate an execution the indexer has not
   * caught up with yet, so a recent execution is read again uncached.
   */
  private async assertRootPending(args: {
    safe: SafeRef;
    guard: Address;
    root: Hex;
    executionDate: Date | null;
  }): Promise<void> {
    if (await this.isRootPending(args)) {
      return;
    }
    const executedAt = args.executionDate
      ? toSecondsTimestamp(args.executionDate)
      : null;
    const isRecent =
      executedAt !== null &&
      toSecondsTimestamp(new Date()) - executedAt <= this.indexerLagSeconds;
    if (isRecent) {
      await this.policyIndexerRepository.clearState({
        chainId: args.safe.chainId,
        safeAddress: args.safe.address,
      });
      if (await this.isRootPending(args)) {
        return;
      }
    }
    throw rejectConfigurationRequest(ErrorMessage.RootNotPending);
  }

  private async isRootPending(args: {
    safe: SafeRef;
    guard: Address;
    root: Hex;
  }): Promise<boolean> {
    const { roots } = await this.policyIndexerRepository.getState({
      safes: [args.safe],
      guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
    });
    const now = toSecondsTimestamp(new Date());
    return roots.some(
      (onChain) =>
        onChain.root === args.root &&
        isAddressEqual(onChain.guard, args.guard) &&
        isRootApplicable(onChain, now),
    );
  }
}
