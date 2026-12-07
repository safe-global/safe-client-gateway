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
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { getSafeTxHash, isQueuedTransaction } from '#/domain/common/utils/safe';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import { SafePolicyGuardAbi } from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import type { SafeRef } from '#/modules/policies/domain/entities/safe-ref.entity';
import { getSafePolicyGuardDeployments } from '#/modules/policies/domain/policy-deployments.constants';
import { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
  isRootApplicable,
} from '#/modules/policies/domain/utils/policy.utils';
import { queuedCalls } from '#/modules/policies/domain/utils/queued-calls.utils';
import { PolicyConfigurationRequestErrorMessage as ErrorMessage } from '#/modules/policies/routes/entities/policy-configuration-request-error-message.entity';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/**
 * Proves a policy configuration request is backed by a Safe transaction
 * calling `requestConfiguration(root)` on the Safe's policy guard, directly or
 * inside a MultiSend batch. It is either queued, and confirmed by a current
 * owner or proposed by a proposer of one, or executed with the root still
 * open on-chain and confirmed by a current owner.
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
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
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

    this.assertQueuedOrExecuted({ safe, transaction });
    this.assertSafeTxHash({ chainId: args.safe.chainId, safe, transaction });
    const guard = this.assertRequestsRoot({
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
    if (transaction.isExecuted) {
      await this.assertRootOpen({
        safe: args.safe,
        guard,
        root: args.root,
        executionDate: transaction.executionDate,
      });
    }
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
        throw this.reject(ErrorMessage.UnknownTransaction);
      }
      throw error;
    }
  }

  /** The Transaction Service serves any Safe's transaction by hash. */
  private assertQueuedOrExecuted(args: {
    safe: Safe;
    transaction: MultisigTransaction;
  }): void {
    if (!isAddressEqual(args.transaction.safe, args.safe.address)) {
      throw this.reject(ErrorMessage.UnknownTransaction);
    }
    if (!(args.transaction.isExecuted || isQueuedTransaction(args))) {
      throw this.reject(ErrorMessage.Superseded);
    }
  }

  /** Recomputed rather than trusting the hash the Transaction Service keys it by. */
  private assertSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
  }): void {
    let safeTxHash: Hash;
    try {
      safeTxHash = getSafeTxHash(args);
    } catch {
      throw this.reject(ErrorMessage.HashMismatch);
    }
    if (safeTxHash !== args.transaction.safeTxHash) {
      throw this.reject(ErrorMessage.HashMismatch);
    }
  }

  /** @returns the policy guard the root is requested on */
  private assertRequestsRoot(args: {
    chainId: string;
    safe: Safe;
    root: Hex;
    transaction: MultisigTransaction;
  }): Address {
    const expected = encodeFunctionData({
      abi: SafePolicyGuardAbi,
      functionName: 'requestConfiguration',
      args: [args.root],
    }).toLowerCase();
    const requests = queuedCalls({
      chainId: args.chainId,
      transaction: args.transaction,
      multiSendDecoder: this.multiSendDecoder,
    }).filter(({ data }) => data.toLowerCase() === expected);
    if (requests.length === 0) {
      throw this.reject(ErrorMessage.NotRequestConfiguration);
    }

    const guards = getSafePolicyGuardDeployments(args.chainId);
    const request = requests.find(
      ({ to }) =>
        guards.some((guard) => isAddressEqual(guard, to)) &&
        [args.safe.guard, args.safe.moduleGuard].some(
          (guard) => guard && isAddressEqual(guard, to),
        ),
    );
    if (!request) {
      throw this.reject(ErrorMessage.NotSafeGuard);
    }
    return request.to;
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
    throw this.reject(ErrorMessage.NotSigned);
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
  private async assertRootOpen(args: {
    safe: SafeRef;
    guard: Address;
    root: Hex;
    executionDate: Date | null;
  }): Promise<void> {
    if (await this.isRootOpen(args)) {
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
      if (await this.isRootOpen(args)) {
        return;
      }
    }
    throw this.reject(ErrorMessage.RootNotOpen);
  }

  private async isRootOpen(args: {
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

  private reject(message: ErrorMessage): HttpExceptionNoLog {
    return new HttpExceptionNoLog(message, HttpStatus.UNPROCESSABLE_ENTITY);
  }
}
