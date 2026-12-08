// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type Address, type Hash, type Hex, isAddressEqual } from 'viem';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { LogSource } from '#/domain/common/entities/log-source.entity';
import { LogType } from '#/domain/common/entities/log-type.entity';
import { SafeSignature } from '#/domain/common/entities/safe-signature';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { getSafeSignature } from '#/domain/common/utils/client-signature';
import {
  type BaseMultisigTransaction,
  getBaseMultisigTransaction,
  getSafeTxHash,
} from '#/domain/common/utils/safe';
import { parseSignaturesByType } from '#/domain/common/utils/signatures';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { IContractsRepository } from '#/modules/contracts/domain/contracts.repository.interface';
import { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type { ProposeTransactionDto } from '#/modules/transactions/domain/entities/propose-transaction.dto.entity';

enum ErrorMessage {
  MalformedHash = 'Could not calculate safeTxHash',
  HashMismatch = 'Invalid safeTxHash',
  InvalidSignature = 'Invalid signature',
  EthSignDisabled = 'eth_sign is disabled',
  DelegateCallDisabled = 'Delegate call is disabled',
  InvalidNonce = 'Invalid nonce',
  InvalidSender = 'Sender is not an owner or delegate',
}

@Injectable()
export class TransactionVerifierHelper {
  private readonly isTrustedDelegateCallEnabled: boolean;
  private readonly isEthSignEnabled: boolean;
  private readonly isApiHashVerificationEnabled: boolean;
  private readonly isApiSignatureVerificationEnabled: boolean;
  private readonly isProposalHashVerificationEnabled: boolean;
  private readonly isProposalSignatureVerificationEnabled: boolean;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(IDelegatesV3Repository)
    private readonly delegatesV3Repository: IDelegatesV3Repository,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
    @Inject(IContractsRepository)
    private readonly contractsRepository: IContractsRepository,
  ) {
    this.isTrustedDelegateCallEnabled = this.configurationService.getOrThrow(
      'features.trustedDelegateCall',
    );
    this.isEthSignEnabled =
      this.configurationService.getOrThrow('features.ethSign');
    this.isApiHashVerificationEnabled = this.configurationService.getOrThrow(
      'features.hashVerification.api',
    );
    this.isApiSignatureVerificationEnabled =
      this.configurationService.getOrThrow(
        'features.signatureVerification.api',
      );
    this.isProposalHashVerificationEnabled =
      this.configurationService.getOrThrow(
        'features.hashVerification.proposal',
      );
    this.isProposalSignatureVerificationEnabled =
      this.configurationService.getOrThrow(
        'features.signatureVerification.proposal',
      );
  }

  public verifyApiTransaction(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
  }): void {
    if (
      args.transaction.isExecuted ||
      args.transaction.nonce < args.safe.nonce
    ) {
      return;
    }
    const code = HttpStatus.BAD_GATEWAY;

    if (this.isApiHashVerificationEnabled) {
      this.verifyApiSafeTxHash({ ...args, code });
    }
    if (this.isApiSignatureVerificationEnabled) {
      this.verifyApiSignatures({ ...args, code });
    }
  }

  /**
   * With `isStrict`, the hash and signature are verified whatever the feature
   * flags, and an unsigned proposal needs an owner or delegate as sender.
   */
  public async verifyProposal(args: {
    chainId: string;
    safe: Safe;
    proposal: ProposeTransactionDto;
    transaction: MultisigTransaction | null;
    isStrict?: boolean;
  }): Promise<void> {
    const code = HttpStatus.UNPROCESSABLE_ENTITY;

    if (Number(args.proposal.nonce) < args.safe.nonce) {
      throw new HttpExceptionNoLog(ErrorMessage.InvalidNonce, code);
    }

    await this.verifyProposalDelegateCall({ ...args, code });

    if (this.isProposalHashVerificationEnabled || args.isStrict) {
      this.verifyProposalSafeTxHash({ ...args, code });
    }
    if (this.isProposalSignatureVerificationEnabled || args.isStrict) {
      await this.verifyProposalSignature({ ...args, code });
    }
  }

  public verifyConfirmation(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
    signature: Hex;
  }): void {
    const code = HttpStatus.UNPROCESSABLE_ENTITY;

    if (
      args.transaction.isExecuted ||
      args.transaction.nonce < args.safe.nonce
    ) {
      throw new HttpExceptionNoLog(ErrorMessage.InvalidNonce, code);
    }

    this.verifyApiTransaction(args);

    if (this.isProposalHashVerificationEnabled) {
      this.verifyConfirmSafeTxHash({ ...args, code });
    }
    if (this.isProposalHashVerificationEnabled) {
      this.verifyConfirmationSignature({ ...args, code });
    }
  }

  private async verifyProposalDelegateCall(args: {
    chainId: string;
    proposal: ProposeTransactionDto;
    code: HttpStatus;
  }): Promise<void> {
    if (args.proposal.operation !== Operation.DELEGATE) {
      return;
    }

    const error = new HttpExceptionNoLog(
      ErrorMessage.DelegateCallDisabled,
      args.code,
    );
    if (!this.isTrustedDelegateCallEnabled) {
      throw error;
    }

    const isTrustedDelegateCallEnabled = await this.contractsRepository
      .isTrustedForDelegateCall({
        chainId: args.chainId,
        contractAddress: args.proposal.to,
      })
      .catch(() => false);

    if (!isTrustedDelegateCallEnabled) {
      throw error;
    }
  }

  private verifyApiSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
    code: HttpStatus;
  }): void {
    let safeTxHash: Hash;
    try {
      safeTxHash = getSafeTxHash(args);
    } catch {
      this.logMalformedSafeTxHash({
        ...args,
        safeTxHash: args.transaction.safeTxHash,
        source: LogSource.Api,
      });
      throw new HttpExceptionNoLog(ErrorMessage.MalformedHash, args.code);
    }

    if (safeTxHash !== args.transaction.safeTxHash) {
      this.logMismatchSafeTxHash({
        ...args,
        safeTxHash: args.transaction.safeTxHash,
        source: LogSource.Api,
      });
      throw new HttpExceptionNoLog(ErrorMessage.HashMismatch, args.code);
    }
  }

  private verifyProposalSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    proposal: ProposeTransactionDto;
    code: HttpStatus;
  }): void {
    const transaction: BaseMultisigTransaction = {
      ...args.proposal,
      nonce: Number(args.proposal.nonce),
      safeTxGas: Number(args.proposal.safeTxGas),
      baseGas: Number(args.proposal.baseGas),
    };

    let safeTxHash: Hash;
    try {
      safeTxHash = getSafeTxHash({
        ...args,
        transaction,
      });
    } catch {
      this.logMalformedSafeTxHash({
        ...args,
        transaction,
        safeTxHash: args.proposal.safeTxHash,
        source: LogSource.Proposal,
      });
      throw new HttpExceptionNoLog(ErrorMessage.MalformedHash, args.code);
    }

    if (safeTxHash !== args.proposal.safeTxHash) {
      this.logMismatchSafeTxHash({
        ...args,
        transaction,
        safeTxHash: args.proposal.safeTxHash,
        source: LogSource.Proposal,
      });
      throw new HttpExceptionNoLog(ErrorMessage.HashMismatch, args.code);
    }
  }

  private verifyConfirmSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
    code: HttpStatus;
  }): void {
    let safeTxHash: Hash;
    try {
      safeTxHash = getSafeTxHash(args);
    } catch {
      this.logMalformedSafeTxHash({
        ...args,
        transaction: args.transaction,
        safeTxHash: args.transaction.safeTxHash,
        source: LogSource.Confirmation,
      });
      throw new HttpExceptionNoLog(ErrorMessage.MalformedHash, args.code);
    }

    if (safeTxHash !== args.transaction.safeTxHash) {
      this.logMismatchSafeTxHash({
        ...args,
        safeTxHash: args.transaction.safeTxHash,
        source: LogSource.Confirmation,
      });
      throw new HttpExceptionNoLog(ErrorMessage.HashMismatch, args.code);
    }
  }

  private verifyApiSignatures(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
    code: HttpStatus;
  }): void {
    if (
      !args.transaction.confirmations ||
      args.transaction.confirmations.length === 0
    ) {
      return;
    }

    for (const confirmation of args.transaction.confirmations) {
      if (!confirmation.signature) {
        continue;
      }

      const signature = new SafeSignature({
        hash: args.transaction.safeTxHash,
        signature: confirmation.signature,
      });

      const isOwner = args.safe.owners.some((owner) => {
        return isAddressEqual(owner, signature.owner);
      });
      if (
        // We can be certain of no ownership changes as we only verify the queue
        !(isOwner && isAddressEqual(signature.owner, confirmation.owner))
      ) {
        this.logInvalidSignature({
          ...args,
          safeTxHash: args.transaction.safeTxHash,
          signerAddress: confirmation.owner,
          signature: confirmation.signature,
          source: LogSource.Api,
        });
        throw new HttpExceptionNoLog(ErrorMessage.InvalidSignature, args.code);
      }
    }
  }

  private async verifyProposalSignature(args: {
    chainId: string;
    safe: Safe;
    proposal: ProposeTransactionDto;
    transaction: MultisigTransaction | null;
    isStrict?: boolean;
    code: HttpStatus;
  }): Promise<void> {
    if (!args.proposal.signature) {
      if (args.isStrict) {
        await this.verifyUnsignedProposalSender(args);
      }
      return;
    }

    let signaturesByType: Array<Hex>;
    try {
      signaturesByType = parseSignaturesByType(args.proposal.signature);
    } catch {
      throw new HttpExceptionNoLog(ErrorMessage.InvalidSignature, args.code);
    }
    const signatures: Array<SafeSignature> = [];

    for (const signatureByType of signaturesByType) {
      const signature = getSafeSignature({
        hash: args.proposal.safeTxHash,
        signature: signatureByType,
        code: args.code,
      });

      const isExisting = args.transaction?.confirmations?.some(
        (confirmation) => {
          return isAddressEqual(confirmation.owner, signature.owner);
        },
      );

      if (
        !(this.isEthSignEnabled || isExisting) &&
        signature.signatureType === SignatureType.EthSign
      ) {
        throw new HttpExceptionNoLog(ErrorMessage.EthSignDisabled, args.code);
      }

      signatures.push(signature);
    }

    const isSender = signatures.some((signature) => {
      return isAddressEqual(signature.owner, args.proposal.sender);
    });
    if (!isSender) {
      this.logInvalidSignature({
        ...args,
        safeTxHash: args.proposal.safeTxHash,
        signerAddress: args.proposal.sender,
        signature: args.proposal.signature,
        source: LogSource.Proposal,
      });
      throw new HttpExceptionNoLog(ErrorMessage.InvalidSignature, args.code);
    }

    const areOwners = signatures.every((signature) => {
      return args.safe.owners.some((owner) => {
        return isAddressEqual(owner, signature.owner);
      });
    });
    if (areOwners || (await this.isDelegate(args))) {
      return;
    }

    this.logInvalidSignature({
      ...args,
      safeTxHash: args.proposal.safeTxHash,
      signerAddress: args.proposal.sender,
      signature: args.proposal.signature,
      source: LogSource.Proposal,
    });
    throw new HttpExceptionNoLog(ErrorMessage.InvalidSignature, args.code);
  }

  private async verifyUnsignedProposalSender(args: {
    chainId: string;
    safe: Safe;
    proposal: ProposeTransactionDto;
    code: HttpStatus;
  }): Promise<void> {
    const isOwner = args.safe.owners.some((owner) => {
      return isAddressEqual(owner, args.proposal.sender);
    });
    if (isOwner || (await this.isDelegate(args))) {
      return;
    }
    throw new HttpExceptionNoLog(ErrorMessage.InvalidSender, args.code);
  }

  private async isDelegate(args: {
    chainId: string;
    safe: Safe;
    proposal: ProposeTransactionDto;
  }): Promise<boolean> {
    const delegates = await this.delegatesV3Repository.getDelegates({
      chainId: args.chainId,
      safeAddress: args.safe.address,
    });
    return delegates.results.some(({ delegate }) => {
      return isAddressEqual(delegate, args.proposal.sender);
    });
  }

  private verifyConfirmationSignature(args: {
    chainId: string;
    safe: Safe;
    transaction: MultisigTransaction;
    signature: Hex;
    code: HttpStatus;
  }): void {
    const signature = getSafeSignature({
      signature: args.signature,
      hash: args.transaction.safeTxHash,
      code: args.code,
    });

    if (
      !this.isEthSignEnabled &&
      signature.signatureType === SignatureType.EthSign
    ) {
      throw new HttpExceptionNoLog(ErrorMessage.EthSignDisabled, args.code);
    }

    const isOwner = args.safe.owners.some((owner) => {
      return isAddressEqual(owner, signature.owner);
    });
    if (!isOwner) {
      this.logInvalidSignature({
        ...args,
        safeTxHash: args.transaction.safeTxHash,
        signerAddress: signature.owner,
        signature: args.signature,
        source: LogSource.Confirmation,
      });
      throw new HttpExceptionNoLog(ErrorMessage.InvalidSignature, args.code);
    }
  }

  private logMalformedSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    safeTxHash: Hash;
    transaction: BaseMultisigTransaction;
    source: LogSource;
  }): void {
    // We do not include the type as it is not a validity error
    this.loggingService.error({
      message: 'Could not calculate safeTxHash',
      chainId: args.chainId,
      safeAddress: args.safe.address,
      safeVersion: args.safe.version,
      safeTxHash: args.safeTxHash,
      transaction: getBaseMultisigTransaction(args.transaction),
      source: args.source,
    });
  }

  private logMismatchSafeTxHash(args: {
    chainId: string;
    safe: Safe;
    safeTxHash: Hash;
    transaction: BaseMultisigTransaction;
    source: LogSource;
  }): void {
    this.loggingService.error({
      event: 'safeTxHash does not match',
      chainId: args.chainId,
      safeAddress: args.safe.address,
      safeVersion: args.safe.version,
      safeTxHash: args.safeTxHash,
      transaction: getBaseMultisigTransaction(args.transaction),
      type: LogType.TransactionValidity,
      source: args.source,
    });
  }

  private logInvalidSignature(args: {
    chainId: string;
    safe: Safe;
    safeTxHash: Hash;
    signerAddress: Address;
    signature: Hex;
    source: LogSource;
  }): void {
    this.loggingService.error({
      event: 'Recovered address does not match signer',
      chainId: args.chainId,
      safeAddress: args.safe.address,
      safeVersion: args.safe.version,
      safeTxHash: args.safeTxHash,
      signerAddress: args.signerAddress,
      signature: args.signature,
      type: LogType.TransactionValidity,
      source: args.source,
    });
  }
}
