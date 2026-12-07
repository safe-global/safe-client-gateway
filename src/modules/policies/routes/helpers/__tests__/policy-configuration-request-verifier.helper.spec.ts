// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { getAddress, type Hex, keccak256, toHex, zeroAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { SignatureType } from '#/domain/common/entities/signature-type.entity';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  getMalformedSignature,
  getSignature,
} from '#/domain/common/utils/__tests__/signatures.builder';
import { getAllMultiSendDeployments } from '#/domain/common/utils/deployments';
import { pageBuilder } from '#/domain/entities/__tests__/page.builder';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { ILoggingService } from '#/logging/logging.interface';
import {
  multiSendEncoder,
  multiSendTransactionsEncoder,
} from '#/modules/contracts/domain/__tests__/encoders/multi-send-encoder.builder';
import { MultiSendDecoder } from '#/modules/contracts/domain/decoders/multi-send-decoder.helper';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import type { Delegate } from '#/modules/delegate/domain/entities/delegate.entity';
import type { IDelegatesV3Repository } from '#/modules/delegate/domain/v3/delegates.v3.repository.interface';
import { requestConfigurationEncoder } from '#/modules/policies/domain/contracts/__tests__/encoders/safe-policy-guard-encoder.builder';
import { policyIndexerConfigurationRootBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/configuration-root.builder';
import { policyIndexerResponseBuilder } from '#/modules/policies/domain/entities/indexer/__tests__/policy-indexer-state.builder';
import type { PolicyIndexerConfigurationRoot } from '#/modules/policies/domain/entities/indexer/policy-indexer-state.entity';
import {
  getSafePolicyGuardDeployments,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import type { IPolicyIndexerRepository } from '#/modules/policies/domain/policy-indexer.repository.interface';
import {
  GUARD_POLICY_TYPES,
  guardPolicyKindsOf,
} from '#/modules/policies/domain/utils/policy.utils';
import { PolicyConfigurationRequestVerifier } from '#/modules/policies/routes/helpers/policy-configuration-request-verifier.helper';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { MultisigTransaction } from '#/modules/safe/domain/entities/multisig-transaction.entity';
import { Operation } from '#/modules/safe/domain/entities/operation.entity';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

const CHAIN_ID = faker.helpers.arrayElement([...POLICY_ENGINE_CHAIN_IDS]);
const GUARD = faker.helpers.arrayElement(
  getSafePolicyGuardDeployments(CHAIN_ID),
);

describe('PolicyConfigurationRequestVerifier', () => {
  const safeRepository: MockedObject<
    Pick<ISafeRepository, 'getSafe' | 'getMultiSigTransaction'>
  > = {
    getSafe: vi.fn(),
    getMultiSigTransaction: vi.fn(),
  };
  const policyIndexerRepository: MockedObject<
    Pick<IPolicyIndexerRepository, 'getState' | 'clearState'>
  > = { getState: vi.fn(), clearState: vi.fn() };
  const delegatesV3Repository: MockedObject<
    Pick<IDelegatesV3Repository, 'getDelegates'>
  > = { getDelegates: vi.fn() };
  const loggingService: MockedObject<Pick<ILoggingService, 'debug' | 'warn'>> =
    { debug: vi.fn(), warn: vi.fn() };

  function mockDelegates(delegates: Array<Delegate>): void {
    delegatesV3Repository.getDelegates.mockResolvedValue(
      pageBuilder<Delegate>().with('results', delegates).build(),
    );
  }

  beforeEach(() => {
    mockDelegates([]);
  });

  function verifierWith(
    args: { ethSign: boolean } = { ethSign: true },
  ): PolicyConfigurationRequestVerifier {
    const configurationService = new FakeConfigurationService();
    configurationService.set('features.ethSign', args.ethSign);
    return new PolicyConfigurationRequestVerifier(
      safeRepository as MockedObject<ISafeRepository>,
      policyIndexerRepository as MockedObject<IPolicyIndexerRepository>,
      delegatesV3Repository as MockedObject<IDelegatesV3Repository>,
      new MultiSendDecoder(loggingService as MockedObject<ILoggingService>),
      configurationService,
    );
  }

  const owner = privateKeyToAccount(generatePrivateKey());
  const root = keccak256(toHex(faker.string.alphanumeric(32)));

  function aSafe(): Safe {
    return safeBuilder()
      .with('owners', [
        owner.address,
        getAddress(faker.finance.ethereumAddress()),
      ])
      .with('guard', GUARD)
      .with('moduleGuard', zeroAddress)
      .build();
  }

  /** A transaction queued on {@link safe} requesting {@link root}, confirmed by the owner. */
  async function aQueuedRequest(
    safe: Safe,
    signatureType: SignatureType = SignatureType.Eoa,
  ): Promise<MultisigTransaction> {
    return await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', GUARD)
      .with(
        'data',
        requestConfigurationEncoder().with('configureRoot', root).encode(),
      )
      .with('operation', Operation.CALL)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType,
      });
  }

  /** A MultiSend batch queued on {@link safe}, delegatecalled on {@link args.multiSend}. */
  async function aBatchedRequest(args: {
    safe: Safe;
    calls: Array<{ operation: Operation; to: `0x${string}`; data: Hex }>;
    multiSend?: `0x${string}`;
  }): Promise<MultisigTransaction> {
    return await multisigTransactionBuilder()
      .with('safe', args.safe.address)
      .with(
        'to',
        args.multiSend ??
          faker.helpers.arrayElement(
            getAllMultiSendDeployments({ chainId: CHAIN_ID }),
          ),
      )
      .with(
        'data',
        multiSendEncoder()
          .with(
            'transactions',
            multiSendTransactionsEncoder(
              args.calls.map((call) => ({ ...call, value: BigInt(0) })),
            ),
          )
          .encode(),
      )
      .with('operation', Operation.DELEGATE)
      .with('isExecuted', false)
      .with('nonce', args.safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe: args.safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
  }

  function aRequestCall(
    to: `0x${string}` = GUARD,
    operation: Operation = Operation.CALL,
  ): { operation: Operation; to: `0x${string}`; data: Hex } {
    return {
      operation,
      to,
      data: requestConfigurationEncoder().with('configureRoot', root).encode(),
    };
  }

  function anUnrelatedCall(): {
    operation: Operation;
    to: `0x${string}`;
    data: Hex;
  } {
    return {
      operation: Operation.CALL,
      to: getAddress(faker.finance.ethereumAddress()),
      data: faker.string.hexadecimal({ length: 72 }) as Hex,
    };
  }

  function mockUpstream(safe: Safe, transaction: MultisigTransaction): void {
    safeRepository.getSafe.mockResolvedValue(safe);
    safeRepository.getMultiSigTransaction.mockResolvedValue(transaction);
  }

  async function verify(args: {
    safe: Safe;
    transaction: MultisigTransaction;
    signature?: Hex;
    verifier?: PolicyConfigurationRequestVerifier;
  }): Promise<unknown> {
    const signature =
      args.signature ??
      (await getSignature({
        signer: owner,
        hash: args.transaction.safeTxHash,
        signatureType: SignatureType.Eoa,
      }));
    return (args.verifier ?? verifierWith()).verify({
      safe: { chainId: CHAIN_ID, address: args.safe.address },
      root,
      safeTxHash: args.transaction.safeTxHash,
      signature,
    });
  }

  function rejection(message: string): HttpExceptionNoLog {
    return new HttpExceptionNoLog(message, HttpStatus.UNPROCESSABLE_ENTITY);
  }

  it('should accept a queued request of the root signed by an owner', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    expect(safeRepository.getMultiSigTransaction).toHaveBeenCalledWith({
      chainId: CHAIN_ID,
      safeTransactionHash: transaction.safeTxHash,
    });
  });

  it('should accept a request on the policy guard in the module guard slot', async () => {
    const safe = { ...aSafe(), guard: zeroAddress, moduleGuard: GUARD };
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).resolves.toBeUndefined();
  });

  it('should accept an eth_sign signature when eth_sign is enabled', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);
    const signature = await getSignature({
      signer: owner,
      hash: transaction.safeTxHash,
      signatureType: SignatureType.EthSign,
    });

    await expect(
      verify({ safe, transaction, signature }),
    ).resolves.toBeUndefined();
  });

  it('should reject an eth_sign signature when eth_sign is disabled', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);
    const signature = await getSignature({
      signer: owner,
      hash: transaction.safeTxHash,
      signatureType: SignatureType.EthSign,
    });

    await expect(
      verify({
        safe,
        transaction,
        signature,
        verifier: verifierWith({ ethSign: false }),
      }),
    ).rejects.toThrow(rejection('eth_sign is disabled'));
  });

  describe.each([SignatureType.ContractSignature, SignatureType.ApprovedHash])(
    '%s',
    (signatureType) => {
      it('should accept a signature the queued transaction is confirmed with', async () => {
        const safe = aSafe();
        const transaction = await aQueuedRequest(safe, signatureType);
        mockUpstream(safe, transaction);
        const [confirmation] = transaction.confirmations ?? [];

        await expect(
          verify({ safe, transaction, signature: confirmation.signature! }),
        ).resolves.toBeUndefined();
      });

      it('should reject a signature the queued transaction is not confirmed with', async () => {
        const safe = aSafe();
        const transaction = {
          ...(await aQueuedRequest(safe, signatureType)),
          confirmations: [],
        };
        mockUpstream(safe, transaction);
        const signature = await getSignature({
          signer: owner,
          hash: transaction.safeTxHash,
          signatureType,
        });

        await expect(verify({ safe, transaction, signature })).rejects.toThrow(
          rejection('Invalid signature'),
        );
      });

      it('should reject the confirmation of a signer who is no longer an owner', async () => {
        const safe = aSafe();
        const transaction = await aQueuedRequest(safe, signatureType);
        const withoutSigner = {
          ...safe,
          owners: safe.owners.filter((address) => address !== owner.address),
        };
        mockUpstream(withoutSigner, transaction);
        const [confirmation] = transaction.confirmations ?? [];

        await expect(
          verify({
            safe: withoutSigner,
            transaction,
            signature: confirmation.signature!,
          }),
        ).rejects.toThrow(rejection('Invalid signature'));
      });
    },
  );

  it('should reject a contract signature other than the one the owner confirmed with', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(
      safe,
      SignatureType.ContractSignature,
    );
    mockUpstream(safe, transaction);
    const signature = await getSignature({
      signer: owner,
      hash: transaction.safeTxHash,
      signatureType: SignatureType.ContractSignature,
    });

    await expect(verify({ safe, transaction, signature })).rejects.toThrow(
      rejection('Invalid signature'),
    );
  });

  it('should reject a transaction the Transaction Service does not hold', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    safeRepository.getSafe.mockResolvedValue(safe);
    safeRepository.getMultiSigTransaction.mockRejectedValue(
      new DataSourceError('Not found', HttpStatus.NOT_FOUND),
    );

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction is unknown for this Safe'),
    );
  });

  it('should reject a transaction the Safe Queue Service holds on another chain', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    safeRepository.getSafe.mockResolvedValue(safe);
    safeRepository.getMultiSigTransaction.mockRejectedValue(
      new HttpExceptionNoLog('Transaction not found', HttpStatus.NOT_FOUND),
    );

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction is unknown for this Safe'),
    );
  });

  it('should forward a Transaction Service failure other than not found', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    const error = new DataSourceError(
      'Service unavailable',
      HttpStatus.SERVICE_UNAVAILABLE,
    );
    safeRepository.getSafe.mockResolvedValue(safe);
    safeRepository.getMultiSigTransaction.mockRejectedValue(error);

    await expect(verify({ safe, transaction })).rejects.toBe(error);
  });

  it('should reject a transaction queued on another Safe', async () => {
    const safe = aSafe();
    const otherSafe = {
      ...aSafe(),
      address: getAddress(faker.finance.ethereumAddress()),
    };
    const transaction = await aQueuedRequest(otherSafe);
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction is unknown for this Safe'),
    );
  });

  it('should reject an unexecuted transaction below the Safe nonce', async () => {
    const safe = { ...aSafe(), nonce: faker.number.int({ min: 1 }) };
    const transaction = await aQueuedRequest(safe);
    mockUpstream({ ...safe, nonce: safe.nonce + 1 }, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction can no longer be executed'),
    );
  });

  it('should not read the chain for a queued request', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);

    await verify({ safe, transaction });

    expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
  });

  describe('executed request', () => {
    const now = faker.date.recent();
    const nowSeconds = Math.floor(now.getTime() / 1_000);

    beforeEach(() => {
      vi.useFakeTimers({ now });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** The request executed: the Safe nonce moved past it. */
    async function anExecutedRequest(
      safe: Safe,
    ): Promise<{ safe: Safe; transaction: MultisigTransaction }> {
      const transaction = await aQueuedRequest(safe);
      return {
        safe: { ...safe, nonce: safe.nonce + 1 },
        transaction: { ...transaction, isExecuted: true },
      };
    }

    function anOpenRoot(): PolicyIndexerConfigurationRoot {
      return policyIndexerConfigurationRootBuilder()
        .with('chainId', CHAIN_ID)
        .with('guard', GUARD)
        .with('root', root)
        .with('status', 'PENDING')
        .with(
          'expiresAt',
          nowSeconds + faker.number.int({ min: 1, max: 1_000 }),
        )
        .build();
    }

    function mockRoots(roots: Array<PolicyIndexerConfigurationRoot>): void {
      policyIndexerRepository.getState.mockResolvedValue(
        policyIndexerResponseBuilder().with('roots', roots).build(),
      );
    }

    it('should accept it with the signature it was confirmed with while the root is open', async () => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      mockUpstream(safe, transaction);
      mockRoots([anOpenRoot()]);
      const [confirmation] = transaction.confirmations ?? [];

      await expect(
        verify({ safe, transaction, signature: confirmation.signature! }),
      ).resolves.toBeUndefined();
      expect(policyIndexerRepository.clearState).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeAddress: safe.address,
      });
      expect(policyIndexerRepository.getState).toHaveBeenCalledWith({
        safes: [{ chainId: CHAIN_ID, address: safe.address }],
        guardPolicyKinds: guardPolicyKindsOf(GUARD_POLICY_TYPES),
      });
      expect(policyIndexerRepository.clearState).toHaveBeenCalledBefore(
        policyIndexerRepository.getState,
      );
    });

    it.each([
      ['applied', 'APPLIED' as const, 1],
      ['invalidated', 'INVALIDATED' as const, 1],
      ['expired', 'PENDING' as const, 0],
    ])('should reject it once the root is %s', async (_, status, expiresIn) => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      mockUpstream(safe, transaction);
      mockRoots([
        {
          ...anOpenRoot(),
          status,
          expiresAt: nowSeconds + expiresIn,
        },
      ]);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The configuration root is not open on-chain'),
      );
    });

    it('should reject it when the chain holds no such root', async () => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      mockUpstream(safe, transaction);
      mockRoots([]);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The configuration root is not open on-chain'),
      );
    });

    it('should reject it when the root is open on another guard', async () => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      mockUpstream(safe, transaction);
      mockRoots([
        {
          ...anOpenRoot(),
          guard: getAddress(faker.finance.ethereumAddress()),
        },
      ]);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection('The configuration root is not open on-chain'),
      );
    });

    it('should reject a signature it was not confirmed with', async () => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      const unconfirmed = { ...transaction, confirmations: [] };
      mockUpstream(safe, unconfirmed);
      mockRoots([anOpenRoot()]);

      await expect(verify({ safe, transaction: unconfirmed })).rejects.toThrow(
        rejection('Invalid signature'),
      );
      expect(policyIndexerRepository.getState).not.toHaveBeenCalled();
    });

    it('should forward a policy indexer failure', async () => {
      const { safe, transaction } = await anExecutedRequest(aSafe());
      mockUpstream(safe, transaction);
      const error = new DataSourceError(
        'Service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
      policyIndexerRepository.getState.mockRejectedValue(error);

      await expect(verify({ safe, transaction })).rejects.toBe(error);
    });
  });

  it('should reject a transaction whose fields do not hash to its safeTxHash', async () => {
    const safe = aSafe();
    const transaction = {
      ...(await aQueuedRequest(safe)),
      value: faker.string.numeric({ length: 3, exclude: ['0'] }),
    };
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('Invalid safeTxHash'),
    );
  });

  it('should reject a transaction requesting another root', async () => {
    const safe = aSafe();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', GUARD)
      .with('data', requestConfigurationEncoder().encode())
      .with('operation', Operation.CALL)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction does not request the configuration root'),
    );
  });

  it('should reject a delegatecall of the request', async () => {
    const safe = aSafe();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', GUARD)
      .with(
        'data',
        requestConfigurationEncoder().with('configureRoot', root).encode(),
      )
      .with('operation', Operation.DELEGATE)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction does not request the configuration root'),
    );
  });

  it('should reject a transaction without data', async () => {
    const safe = aSafe();
    const transaction = await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', GUARD)
      .with('data', null)
      .with('operation', Operation.CALL)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection('The Safe transaction does not request the configuration root'),
    );
  });

  it('should reject a request on a policy guard the Safe has not enabled', async () => {
    const otherGuard = getSafePolicyGuardDeployments(CHAIN_ID).find(
      (guard) => guard !== GUARD,
    )!;
    const safe = { ...aSafe(), guard: otherGuard };
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection("The Safe transaction does not target the Safe's policy guard"),
    );
  });

  it('should reject a request on an enabled guard that is not a known policy guard', async () => {
    const unknownGuard = getAddress(faker.finance.ethereumAddress());
    const safe = { ...aSafe(), guard: unknownGuard };
    const transaction = await multisigTransactionBuilder()
      .with('safe', safe.address)
      .with('to', unknownGuard)
      .with(
        'data',
        requestConfigurationEncoder().with('configureRoot', root).encode(),
      )
      .with('operation', Operation.CALL)
      .with('isExecuted', false)
      .with('nonce', safe.nonce)
      .buildWithConfirmations({
        chainId: CHAIN_ID,
        safe,
        signers: [owner],
        signatureType: SignatureType.Eoa,
      });
    mockUpstream(safe, transaction);

    await expect(verify({ safe, transaction })).rejects.toThrow(
      rejection("The Safe transaction does not target the Safe's policy guard"),
    );
  });

  it('should reject a signature of someone who is not an owner', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);
    const signature = await getSignature({
      signer: privateKeyToAccount(generatePrivateKey()),
      hash: transaction.safeTxHash,
      signatureType: SignatureType.Eoa,
    });

    await expect(verify({ safe, transaction, signature })).rejects.toThrow(
      rejection('Invalid signature'),
    );
  });

  it('should reject a signature of another hash', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);
    const signature = await getSignature({
      signer: owner,
      hash: keccak256(toHex(faker.string.alphanumeric(32))),
      signatureType: SignatureType.Eoa,
    });

    await expect(verify({ safe, transaction, signature })).rejects.toThrow(
      rejection('Invalid signature'),
    );
  });

  it('should reject a malformed signature', async () => {
    const safe = aSafe();
    const transaction = await aQueuedRequest(safe);
    mockUpstream(safe, transaction);

    await expect(
      verify({
        safe,
        transaction,
        signature: getMalformedSignature('Could not recover address'),
      }),
    ).rejects.toThrow(rejection('Invalid signature'));
  });

  describe('MultiSend batch', () => {
    it('should accept a batch that requests the root on the Safe guard among other calls', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [anUnrelatedCall(), aRequestCall()],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).resolves.toBeUndefined();
    });

    it('should check an executed batch against the guard of its request call', async () => {
      const now = faker.date.recent();
      vi.useFakeTimers({ now });
      const safe = aSafe();
      const queued = await aBatchedRequest({ safe, calls: [aRequestCall()] });
      const transaction = { ...queued, isExecuted: true };
      mockUpstream({ ...safe, nonce: safe.nonce + 1 }, transaction);
      policyIndexerRepository.getState.mockResolvedValue(
        policyIndexerResponseBuilder()
          .with('roots', [
            policyIndexerConfigurationRootBuilder()
              .with('chainId', CHAIN_ID)
              .with('guard', GUARD)
              .with('root', root)
              .with('status', 'PENDING')
              .with('expiresAt', Math.floor(now.getTime() / 1_000) + 60)
              .build(),
          ])
          .build(),
      );
      const [confirmation] = transaction.confirmations ?? [];

      await expect(
        verify({
          safe: { ...safe, nonce: safe.nonce + 1 },
          transaction,
          signature: confirmation.signature!,
        }),
      ).resolves.toBeUndefined();
      vi.useRealTimers();
    });

    it('should reject a batch delegatecalled on a contract other than MultiSend', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall()],
        multiSend: getAddress(faker.finance.ethereumAddress()),
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject a batch that delegatecalls the request', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall(GUARD, Operation.DELEGATE)],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          'The Safe transaction does not request the configuration root',
        ),
      );
    });

    it('should reject a batch that requests the root on another contract', async () => {
      const safe = aSafe();
      const transaction = await aBatchedRequest({
        safe,
        calls: [aRequestCall(getAddress(faker.finance.ethereumAddress()))],
      });
      mockUpstream(safe, transaction);

      await expect(verify({ safe, transaction })).rejects.toThrow(
        rejection(
          "The Safe transaction does not target the Safe's policy guard",
        ),
      );
    });
  });

  describe('proposer', () => {
    const proposer = privateKeyToAccount(generatePrivateKey());

    async function proposerSignature(
      transaction: MultisigTransaction,
    ): Promise<Hex> {
      return await getSignature({
        signer: proposer,
        hash: transaction.safeTxHash,
        signatureType: SignatureType.Eoa,
      });
    }

    it('should accept a queued request signed by a proposer of an owner', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      mockUpstream(safe, transaction);
      mockDelegates([
        delegateBuilder()
          .with('safe', safe.address)
          .with('delegate', proposer.address)
          .with('delegator', owner.address)
          .build(),
      ]);

      await expect(
        verify({
          safe,
          transaction,
          signature: await proposerSignature(transaction),
        }),
      ).resolves.toBeUndefined();
      expect(delegatesV3Repository.getDelegates).toHaveBeenCalledWith({
        chainId: CHAIN_ID,
        safeAddress: safe.address,
        delegate: proposer.address,
      });
    });

    it('should reject a proposer whose delegator is no longer an owner', async () => {
      const safe = aSafe();
      const transaction = await aQueuedRequest(safe);
      mockUpstream(safe, transaction);
      mockDelegates([
        delegateBuilder()
          .with('safe', safe.address)
          .with('delegate', proposer.address)
          .with('delegator', getAddress(faker.finance.ethereumAddress()))
          .build(),
      ]);

      await expect(
        verify({
          safe,
          transaction,
          signature: await proposerSignature(transaction),
        }),
      ).rejects.toThrow(rejection('Invalid signature'));
    });

    it('should not accept a proposer signature for an executed request', async () => {
      const safe = aSafe();
      const queued = await aQueuedRequest(safe);
      const transaction = { ...queued, isExecuted: true };
      mockUpstream({ ...safe, nonce: safe.nonce + 1 }, transaction);
      mockDelegates([
        delegateBuilder()
          .with('safe', safe.address)
          .with('delegate', proposer.address)
          .with('delegator', owner.address)
          .build(),
      ]);

      await expect(
        verify({
          safe: { ...safe, nonce: safe.nonce + 1 },
          transaction,
          signature: await proposerSignature(transaction),
        }),
      ).rejects.toThrow(rejection('Invalid signature'));
      expect(delegatesV3Repository.getDelegates).not.toHaveBeenCalled();
    });
  });
});
