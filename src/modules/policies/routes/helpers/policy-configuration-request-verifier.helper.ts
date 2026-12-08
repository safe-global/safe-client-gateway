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
import { SAFE_QUEUE_SERVICE_MAX_LIMIT } from '#/domain/common/constants';
import { SafeSignature } from '#/domain/common/entities/safe-signature';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { isQueuedTransaction } from '#/domain/common/utils/safe';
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
import {
  assertQueuedOrExecuted,
  assertSafeTxHash,
  rejectConfigurationRequest,
} from '#/modules/policies/routes/helpers/policy-configuration-request.helper';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

/**
 * Proves a policy configuration request is backed by a Safe transaction
 * calling `requestConfiguration(root)` on the Safe's policy guard, directly or
 * inside a MultiSend batch. It is either queued, and confirmed by a current
 * owner or proposed by a proposer of one, or executed with the root still
 * pending on the policy guard and confirmed by a current owner.
 *
 * Also decides whether a stored request may be discarded: only while nothing
 * on-chain or in the queue can still apply its root.
 */
@Injectable()
export class PolicyConfigurationRequestVerifier {
  private static readonly MAX_QUEUE_PAGES_TO_SCAN = 10;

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

    assertQueuedOrExecuted({ safe, transaction });
    assertSafeTxHash({ chainId: args.safe.chainId, safe, transaction });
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
      await this.assertRootPending({
        safe: args.safe,
        guard,
        root: args.root,
        executionDate: transaction.executionDate,
      });
    }
  }

  /**
   * A root can be discarded once it was never requested, its request was
   * rejected or replaced, or it can no longer be applied on-chain. The
   * indexer is read uncached, as a request executed moments ago may not be in
   * its cached state yet.
   *
   * @throws {HttpExceptionNoLog} 409 while the root is pending or applied on
   * a policy guard, or requested by a transaction in the Safe's queue
   */
  public async assertDiscardable(args: {
    safe: SafeRef;
    root: Hex;
  }): Promise<void> {
    await this.policyIndexerRepository.clearState({
      chainId: args.safe.chainId,
      safeAddress: args.safe.address,
    });
    const [{ roots }, isQueued] = await Promise.all([
      this.policyIndexerRepository.getState({
        safes: [args.safe],
        guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
      }),
      this.isRequestQueued(args),
    ]);

    const now = toSecondsTimestamp(new Date());
    const isOnChain = roots.some(
      (onChain) =>
        onChain.root === args.root &&
        (onChain.status === 'APPLIED' || isRootApplicable(onChain, now)),
    );
    if (isOnChain) {
      throw new HttpExceptionNoLog(
        'The configuration root is pending or applied on the policy guard, so its configurations cannot be discarded',
        HttpStatus.CONFLICT,
      );
    }
    if (isQueued) {
      throw new HttpExceptionNoLog(
        "The configuration root is requested by a transaction in the Safe's queue: reject or replace it before discarding the configurations",
        HttpStatus.CONFLICT,
      );
    }
  }

  /** Whether a queued transaction calls `requestConfiguration(root)` on a policy guard. */
  private async isRequestQueued(args: {
    safe: SafeRef;
    root: Hex;
  }): Promise<boolean> {
    const safe = await this.safeRepository.getSafe(args.safe);
    const expected = encodeFunctionData({
      abi: SafePolicyGuardAbi,
      functionName: 'requestConfiguration',
      args: [args.root],
    }).toLowerCase();
    const guards = getSafePolicyGuardDeployments(args.safe.chainId);

    for (
      let page = 0;
      page < PolicyConfigurationRequestVerifier.MAX_QUEUE_PAGES_TO_SCAN;
      page++
    ) {
      const queue = await this.safeRepository.getTransactionQueue({
        chainId: args.safe.chainId,
        safe,
        limit: SAFE_QUEUE_SERVICE_MAX_LIMIT,
        offset: page * SAFE_QUEUE_SERVICE_MAX_LIMIT,
      });
      const requests = queue.results.some(
        (transaction) =>
          isQueuedTransaction({ safe, transaction }) &&
          queuedCalls({
            chainId: args.safe.chainId,
            transaction,
            multiSendDecoder: this.multiSendDecoder,
          }).some(
            ({ to, data }) =>
              data.toLowerCase() === expected &&
              guards.some((guard) => isAddressEqual(guard, to)),
          ),
      );
      if (requests) {
        return true;
      }
      if (!queue.next) {
        return false;
      }
    }
    // A queue longer than the scan cannot be ruled out.
    return true;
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
      throw rejectConfigurationRequest(ErrorMessage.NotRequestConfiguration);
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
      throw rejectConfigurationRequest(ErrorMessage.NotSafeGuard);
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
