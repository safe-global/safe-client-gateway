// SPDX-License-Identifier: FSL-1.1-MIT
import type { UUID } from 'node:crypto';
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import {
  type Address,
  encodeFunctionData,
  getAddress,
  type Hex,
  parseAbi,
} from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { UniqueConstraintError } from '#/datasources/errors/unique-constraint-error';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { getSafeTxHash } from '#/domain/common/utils/safe';
import type { ILoggingService } from '#/logging/logging.interface';
import { siweAuthPayloadDtoBuilder } from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { IFeatureFlagService } from '#/modules/chains/feature-flags/feature-flag.service.interface';
import { SafeDecoder } from '#/modules/contracts/domain/decoders/safe-decoder.helper';
import type { IEntitlementEnforcement } from '#/modules/entitlements/domain/entitlement-enforcement.interface';
import { FeatureNotGrantedError } from '#/modules/entitlements/domain/errors/feature-not-granted.error';
import { multisigTransactionBuilder } from '#/modules/safe/domain/entities/__tests__/multisig-transaction.builder';
import { safeBuilder } from '#/modules/safe/domain/entities/__tests__/safe.builder';
import type { Safe } from '#/modules/safe/domain/entities/safe.entity';
import type { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';
import {
  safeTxHashBuilder,
  spaceTransactionNoteBuilder,
} from '#/modules/space-transaction-notes/domain/entities/__tests__/space-transaction-note.builder';
import type { FoundSpaceTransactionNote } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import type { ISpaceTransactionNotesRepository } from '#/modules/space-transaction-notes/domain/space-transaction-notes.repository.interface';
import type { ISpaceSafesRepository } from '#/modules/spaces/domain/safes/space-safes.repository.interface';
import type { ISpacesRepository } from '#/modules/spaces/domain/spaces.repository.interface';
import {
  nestedTransactionDtoBuilder,
  proposeTransactionDtoBuilder,
} from '#/modules/transactions/routes/entities/__tests__/propose-transaction.dto.builder';
import { transferTransactionInfoBuilder } from '#/modules/transactions/routes/entities/__tests__/transfer-transaction-info.builder';
import { ConflictType } from '#/modules/transactions/routes/entities/conflict-type.entity';
import { MultisigExecutionInfo } from '#/modules/transactions/routes/entities/multisig-execution-info.entity';
import type { NestedTransactionDto } from '#/modules/transactions/routes/entities/propose-transaction.dto.entity';
import { ConflictHeaderQueuedItem } from '#/modules/transactions/routes/entities/queued-items/conflict-header-queued-item.entity';
import {
  LabelItem,
  LabelQueuedItem,
} from '#/modules/transactions/routes/entities/queued-items/label-queued-item.entity';
import { SpaceTransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/space-transaction-queued-item.entity';
import { TransactionQueuedItem } from '#/modules/transactions/routes/entities/queued-items/transaction-queued-item.entity';
import type { SpaceProposeTransactionDto } from '#/modules/transactions/routes/entities/space-propose-transaction.dto.entity';
import { Transaction } from '#/modules/transactions/routes/entities/transaction.entity';
import type { TransactionDetails } from '#/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import { TransactionStatus } from '#/modules/transactions/routes/entities/transaction-status.entity';
import { SpaceTransactionNotesService } from '#/modules/transactions/routes/space-transaction-notes.service';
import type { TransactionsService } from '#/modules/transactions/routes/transactions.service';
import { memberBuilder } from '#/modules/users/datasources/entities/__tests__/member.entity.db.builder';
import { userBuilder } from '#/modules/users/datasources/entities/__tests__/users.entity.db.builder';
import { createMockMemberEncryptionService } from '#/modules/users/domain/members/__tests__/member-encryption.service.mock';
import type { IMembersRepository } from '#/modules/users/domain/members/members.repository.interface';
import { AddressInfo } from '#/routes/common/entities/address-info.entity';

const APPROVE_HASH_ABI = parseAbi([
  'function approveHash(bytes32 hashToApprove)',
]);
const DELETE_WINDOW_SECONDS = faker.number.int({ min: 60, max: 3_600 });
const DELETE_WINDOW_MS = DELETE_WINDOW_SECONDS * 1_000;

describe('SpaceTransactionNotesService', () => {
  const spaceId = faker.number.int({ min: 1 });
  const spaceUuid = faker.string.uuid() as UUID;
  const authPayloadDto = siweAuthPayloadDtoBuilder().build();
  const userId = Number(authPayloadDto.sub);
  const authPayload = new AuthPayload(authPayloadDto);

  let membersRepository: MockedObject<IMembersRepository>;
  let spaceSafesRepository: MockedObject<ISpaceSafesRepository>;
  let spacesRepository: MockedObject<ISpacesRepository>;
  let entitlements: MockedObject<IEntitlementEnforcement>;
  let notesRepository: MockedObject<ISpaceTransactionNotesRepository>;
  let transactionsService: MockedObject<TransactionsService>;
  let safeRepository: MockedObject<ISafeRepository>;
  let loggingService: MockedObject<ILoggingService>;
  let featureFlagService: MockedObject<IFeatureFlagService>;
  let configurationService: FakeConfigurationService;
  let target: SpaceTransactionNotesService;

  function buildService(): SpaceTransactionNotesService {
    return new SpaceTransactionNotesService(
      membersRepository,
      spaceSafesRepository,
      spacesRepository,
      entitlements,
      notesRepository,
      transactionsService,
      safeRepository,
      new SafeDecoder(),
      createMockMemberEncryptionService(),
      featureFlagService,
      configurationService,
      loggingService,
    );
  }

  /**
   * A proposal on the route Safe whose parent call approves its nested
   * transaction, hashed on the child Safe (the parent call's `to`), which
   * `getSafe` returns, owned by `parent`. `approvedHash` makes the call
   * approve another hash.
   */
  function nestedProposal(args: {
    chainId: string;
    parent: Address;
    approvedHash?: Hex;
  }): {
    dto: SpaceProposeTransactionDto;
    childHash: Hex;
    childSafe: Safe;
    nestedTransaction: NestedTransactionDto;
  } {
    const childSafe = safeBuilder()
      .with('version', '1.3.0')
      .with('owners', [args.parent])
      .build();
    const nestedTo = getAddress(faker.finance.ethereumAddress());
    const nestedTransaction = nestedTransactionDtoBuilder()
      .with('to', nestedTo)
      .build();
    const childHash = getSafeTxHash({
      chainId: args.chainId,
      safe: childSafe,
      transaction: {
        ...nestedTransaction,
        to: nestedTo,
        nonce: Number(nestedTransaction.nonce),
        safeTxGas: Number(nestedTransaction.safeTxGas),
        baseGas: Number(nestedTransaction.baseGas),
      },
    });
    safeRepository.getSafe.mockResolvedValue(childSafe);
    return {
      childHash,
      childSafe,
      nestedTransaction,
      dto: {
        ...proposeTransactionDtoBuilder()
          .with('to', childSafe.address)
          .with(
            'data',
            encodeFunctionData({
              abi: APPROVE_HASH_ABI,
              functionName: 'approveHash',
              args: [args.approvedHash ?? childHash],
            }),
          )
          .with('nestedTransaction', nestedTransaction)
          .build(),
        workspaceNote: faker.lorem.sentence(),
      },
    };
  }

  function proposal(
    workspaceNote: string | null = faker.lorem.sentence(),
  ): SpaceProposeTransactionDto {
    return { ...proposeTransactionDtoBuilder().build(), workspaceNote };
  }

  function transactionDetails(safeAddress: Address): TransactionDetails {
    return { safeAddress, txId: faker.string.uuid() } as TransactionDetails;
  }

  /** An active member of the space, as `IMembersRepository.find` returns it. */
  function author(id: number): ReturnType<typeof memberBuilder> {
    return memberBuilder()
      .with('user', userBuilder().with('id', id).build())
      .with('status', 'ACTIVE');
  }

  beforeEach(() => {
    vi.useRealTimers();
    membersRepository = {
      findOne: vi.fn().mockResolvedValue(memberBuilder().build()),
      find: vi.fn().mockResolvedValue([]),
    } as MockedObject<IMembersRepository>;
    spaceSafesRepository = {
      existsInSpace: vi.fn().mockResolvedValue(true),
    } as MockedObject<ISpaceSafesRepository>;
    spacesRepository = {
      findUuidById: vi.fn().mockResolvedValue(spaceUuid),
    } as MockedObject<ISpacesRepository>;
    entitlements = {
      assertFeatureGranted: vi.fn().mockResolvedValue(undefined),
    } as MockedObject<IEntitlementEnforcement>;
    notesRepository = {
      create: vi.fn().mockResolvedValue(spaceTransactionNoteBuilder().build()),
      findByTransactions: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue(undefined),
    } as MockedObject<ISpaceTransactionNotesRepository>;
    transactionsService = {
      submitProposal: vi.fn().mockResolvedValue(undefined),
      getProposedTransactionDetails: vi.fn(),
    } as MockedObject<TransactionsService>;
    safeRepository = {
      getSafe: vi.fn(),
      hasMultisigTransaction: vi.fn().mockResolvedValue(false),
      getMultiSigTransaction: vi
        .fn()
        .mockResolvedValue(
          multisigTransactionBuilder().with('isExecuted', false).build(),
        ),
    } as MockedObject<ISafeRepository>;
    loggingService = {
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    } as MockedObject<ILoggingService>;
    featureFlagService = {
      isFeatureEnabled: vi.fn().mockResolvedValue(true),
    } as MockedObject<IFeatureFlagService>;
    configurationService = new FakeConfigurationService();
    configurationService.set(
      'spaces.transactionNotes.deleteWindowSeconds',
      DELETE_WINDOW_SECONDS,
    );
    target = buildService();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('propose', () => {
    const chainId = faker.string.numeric();
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    it('rejects a non-member before anything else', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(),
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not a member of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(spaceSafesRepository.existsInSpace).not.toHaveBeenCalled();
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
    });

    it('rejects a note on a chain without Workspace notes, before checking the plan or proposing', async () => {
      featureFlagService.isFeatureEnabled.mockResolvedValue(false);

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(),
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Workspace notes are not available on this chain',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(featureFlagService.isFeatureEnabled).toHaveBeenCalledWith(
        chainId,
        'WORKSPACE_NOTES',
      );
      expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
    });

    it('proposes without a note on a chain without Workspace notes', async () => {
      featureFlagService.isFeatureEnabled.mockResolvedValue(false);
      const details = transactionDetails(safeAddress);
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(null),
          authPayload,
        }),
      ).resolves.toStrictEqual({ ...details, workspaceNote: null });
      expect(featureFlagService.isFeatureEnabled).not.toHaveBeenCalled();
      expect(transactionsService.submitProposal).toHaveBeenCalledTimes(1);
    });

    it('checks the child Safe for a nested proposal', async () => {
      const { dto } = nestedProposal({ chainId, parent: safeAddress });
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        transactionDetails(safeAddress),
      );

      await target.propose({ spaceId, chainId, safeAddress, dto, authPayload });

      expect(spaceSafesRepository.existsInSpace).toHaveBeenNthCalledWith(1, {
        spaceId,
        chainId,
        address: dto.to,
      });
    });

    it('rejects a nested proposal whose child Safe is not in the Workspace, before proposing', async () => {
      const { dto } = nestedProposal({ chainId, parent: safeAddress });
      spaceSafesRepository.existsInSpace.mockResolvedValue(false);

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Safe is not in this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
    });

    it('rejects with 402 when the plan does not grant workspace_notes, before proposing', async () => {
      entitlements.assertFeatureGranted.mockRejectedValue(
        new FeatureNotGrantedError('workspace_notes'),
      );

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(),
          authPayload,
        }),
      ).rejects.toBeInstanceOf(FeatureNotGrantedError);
      expect(entitlements.assertFeatureGranted).toHaveBeenCalledWith({
        spaceId,
        featureKey: 'workspace_notes',
      });
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
    });

    it('rejects with 409 when the transaction already has a note, before proposing', async () => {
      const dto = proposal();
      notesRepository.findByTransactions.mockResolvedValue([
        spaceTransactionNoteBuilder().build(),
      ]);

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'This transaction already has a Workspace note',
          HttpStatus.CONFLICT,
        ),
      );
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId,
        safeTxHashes: [dto.safeTxHash],
        withText: false,
        withSafeAddress: false,
      });
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
    });

    it('saves nothing when submitProposal throws, and rethrows', async () => {
      const error = new Error(faker.lorem.sentence());
      transactionsService.submitProposal.mockRejectedValue(error);

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(),
          authPayload,
        }),
      ).rejects.toBe(error);
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('never sends the note upstream or to the proposal log', async () => {
      const { workspaceNote: _, ...proposeTransactionDto } = proposal();
      const dto = {
        ...proposeTransactionDto,
        workspaceNote: faker.lorem.sentence(),
      };
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        transactionDetails(safeAddress),
      );

      await target.propose({ spaceId, chainId, safeAddress, dto, authPayload });

      expect(transactionsService.submitProposal).toHaveBeenCalledWith({
        chainId,
        safeAddress,
        proposeTransactionDto,
      });
    });

    it('saves the note on the child transaction only for a nested proposal', async () => {
      const { dto, childHash } = nestedProposal({
        chainId,
        parent: safeAddress,
      });
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        transactionDetails(safeAddress),
      );

      await target.propose({ spaceId, chainId, safeAddress, dto, authPayload });

      expect(safeRepository.getSafe).toHaveBeenCalledWith({
        chainId,
        address: dto.to,
      });
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId,
        safeTxHashes: [childHash],
        withText: false,
        withSafeAddress: false,
      });
      expect(notesRepository.create).toHaveBeenCalledWith({
        spaceId,
        spaceUuid,
        createdBy: userId,
        note: dto.workspaceNote,
        target: { chainId, safeAddress: dto.to, safeTxHash: childHash },
      });
      expect(spaceSafesRepository.existsInSpace).toHaveBeenCalledTimes(1);
    });

    it('rejects a nested proposal whose approveHash call names a hash other than its nested transaction, before proposing', async () => {
      const { dto } = nestedProposal({
        chainId,
        parent: safeAddress,
        approvedHash: safeTxHashBuilder(),
      });

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Nested transaction does not match the hash it approves',
          HttpStatus.UNPROCESSABLE_ENTITY,
        ),
      );
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('rejects a nested proposal on a Safe with no version, and logs why', async () => {
      const { dto, childSafe } = nestedProposal({
        chainId,
        parent: safeAddress,
      });
      safeRepository.getSafe.mockResolvedValue({ ...childSafe, version: null });

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Nested transaction does not match the hash it approves',
          HttpStatus.UNPROCESSABLE_ENTITY,
        ),
      );
      expect(loggingService.debug).toHaveBeenCalledWith({
        message: 'Nested transaction not hashed',
        chainId,
        safeVersion: null,
        errorName: 'Error',
      });
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('logs no client input when a nested transaction value cannot be hashed', async () => {
      const { dto, childSafe, nestedTransaction } = nestedProposal({
        chainId,
        parent: safeAddress,
      });
      const value = `${faker.number.int({ min: 1, max: 9 })}.5`;

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: { ...dto, nestedTransaction: { ...nestedTransaction, value } },
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Nested transaction does not match the hash it approves',
          HttpStatus.UNPROCESSABLE_ENTITY,
        ),
      );
      expect(loggingService.debug).toHaveBeenCalledWith({
        message: 'Nested transaction not hashed',
        chainId,
        safeVersion: childSafe.version,
        errorName: 'SyntaxError',
      });
      expect(loggingService.debug).toHaveBeenCalledTimes(1);
    });

    it('rejects with 409 a note on a transaction that already exists, before proposing', async () => {
      const dto = proposal();
      safeRepository.hasMultisigTransaction.mockResolvedValue(true);

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'A Workspace note can only be written when its transaction is proposed',
          HttpStatus.CONFLICT,
        ),
      );
      expect(safeRepository.hasMultisigTransaction).toHaveBeenCalledWith({
        safeTxHash: dto.safeTxHash,
      });
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('rejects with 409 a note on a nested proposal whose child transaction already exists, before proposing', async () => {
      const { dto, childHash } = nestedProposal({
        chainId,
        parent: safeAddress,
      });
      safeRepository.hasMultisigTransaction.mockImplementation(
        ({ safeTxHash }) => Promise.resolve(safeTxHash === childHash),
      );

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'A Workspace note can only be written when its transaction is proposed',
          HttpStatus.CONFLICT,
        ),
      );
      expect(safeRepository.hasMultisigTransaction).toHaveBeenCalledWith({
        safeTxHash: childHash,
      });
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('does not look the transaction up without a note', async () => {
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        transactionDetails(safeAddress),
      );

      await target.propose({
        spaceId,
        chainId,
        safeAddress,
        dto: proposal(null),
        authPayload,
      });

      expect(safeRepository.hasMultisigTransaction).not.toHaveBeenCalled();
      expect(transactionsService.submitProposal).toHaveBeenCalledTimes(1);
    });

    it('rejects with 403 a nested proposal whose parent Safe does not own the child, before proposing', async () => {
      const { dto } = nestedProposal({
        chainId,
        parent: getAddress(faker.finance.ethereumAddress()),
      });

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'The proposing Safe is not an owner of the nested Safe',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(transactionsService.submitProposal).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });

    it('does not check the nested transaction when there is no note', async () => {
      const { dto } = nestedProposal({
        chainId,
        parent: safeAddress,
        approvedHash: safeTxHashBuilder(),
      });
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        transactionDetails(safeAddress),
      );

      await target.propose({
        spaceId,
        chainId,
        safeAddress,
        dto: { ...dto, workspaceNote: null },
        authPayload,
      });

      expect(safeRepository.getSafe).not.toHaveBeenCalled();
      expect(transactionsService.submitProposal).toHaveBeenCalledTimes(1);
    });

    it('returns the details with the saved note', async () => {
      const now = faker.date.recent();
      vi.useFakeTimers({ now });
      const dto = proposal();
      const details = transactionDetails(safeAddress);
      const member = author(userId).build();
      const saved = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', chainId)
        .with('safeAddress', safeAddress)
        .with('safeTxHash', safeTxHashBuilder())
        .with('note', dto.workspaceNote ?? '')
        .with('createdBy', userId)
        .with('createdAt', now)
        .build();
      notesRepository.create.mockResolvedValue(saved);
      membersRepository.find.mockResolvedValue([member]);
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).resolves.toStrictEqual({
        ...details,
        workspaceNote: {
          chainId,
          safeTxHash: saved.safeTxHash,
          hidden: false,
          text: saved.note,
          author: member.name,
          createdAt: now,
          isMine: true,
        },
      });
      expect(membersRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          select: { id: true, name: true, user: { id: true } },
        }),
      );
    });

    it('returns the saved note with a null author, not an error, when its author cannot be read', async () => {
      const now = faker.date.recent();
      vi.useFakeTimers({ now });
      const dto = proposal();
      const details = transactionDetails(safeAddress);
      const saved = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', chainId)
        .with('safeAddress', safeAddress)
        .with('note', dto.workspaceNote ?? '')
        .with('createdBy', userId)
        .with('createdAt', now)
        .build();
      const error = new Error(faker.lorem.sentence());
      notesRepository.create.mockResolvedValue(saved);
      membersRepository.find.mockRejectedValue(error);
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).resolves.toStrictEqual({
        ...details,
        workspaceNote: {
          chainId,
          safeTxHash: saved.safeTxHash,
          hidden: false,
          text: saved.note,
          author: null,
          createdAt: now,
          isMine: true,
        },
      });
      expect(loggingService.error).toHaveBeenCalledWith({
        message: 'Workspace note author not read after saving the note',
        spaceId,
        chainId,
        safeTxHash: dto.safeTxHash,
        error: error.message,
      });
    });

    it('returns a null workspaceNote and logs a conflict when another note was written meanwhile', async () => {
      const dto = proposal();
      const details = transactionDetails(safeAddress);
      notesRepository.create.mockRejectedValue(
        new UniqueConstraintError(
          'This transaction already has a Workspace note',
        ),
      );
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).resolves.toStrictEqual({
        ...details,
        workspaceNote: null,
      });
      expect(loggingService.warn).toHaveBeenCalledWith({
        message:
          'Workspace note not saved after its proposal: another note was written meanwhile',
        conflict: true,
        spaceId,
        chainId,
        safeTxHash: dto.safeTxHash,
      });
      expect(loggingService.error).not.toHaveBeenCalled();
    });

    it('returns a null workspaceNote, not an error, when create fails otherwise after a successful proposal', async () => {
      const dto = proposal();
      const details = transactionDetails(safeAddress);
      const driverError = Object.assign(new Error(faker.lorem.sentence()), {
        code: '08006',
      });
      // The failed query carries its parameters, the note text among them.
      notesRepository.create.mockRejectedValue(
        new QueryFailedError(
          faker.lorem.sentence(),
          [dto.workspaceNote],
          driverError,
        ),
      );
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({ spaceId, chainId, safeAddress, dto, authPayload }),
      ).resolves.toStrictEqual({
        ...details,
        workspaceNote: null,
      });
      // Exactly these fields: the note text appears in none of them.
      expect(loggingService.error).toHaveBeenCalledWith({
        message: 'Workspace note not saved after its proposal',
        spaceId,
        chainId,
        safeTxHash: dto.safeTxHash,
        error: driverError.message,
      });
    });

    it('still saves the note when getProposedTransactionDetails throws, and rethrows', async () => {
      const error = new Error(faker.lorem.sentence());
      transactionsService.getProposedTransactionDetails.mockRejectedValue(
        error,
      );

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(),
          authPayload,
        }),
      ).rejects.toBe(error);
      expect(notesRepository.create).toHaveBeenCalledTimes(1);
    });

    it('proposes without checking the plan when there is no note', async () => {
      const details = transactionDetails(safeAddress);
      transactionsService.getProposedTransactionDetails.mockResolvedValue(
        details,
      );

      await expect(
        target.propose({
          spaceId,
          chainId,
          safeAddress,
          dto: proposal(null),
          authPayload,
        }),
      ).resolves.toStrictEqual({
        ...details,
        workspaceNote: null,
      });
      expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
      expect(notesRepository.create).not.toHaveBeenCalled();
    });
  });

  describe('findNotes', () => {
    it('rejects a chain without Workspace notes before reading any', async () => {
      const chainId = faker.string.numeric();
      featureFlagService.isFeatureEnabled.mockResolvedValue(false);

      await expect(
        target.findNotes({
          spaceId,
          chainId,
          safeTxHashes: [safeTxHashBuilder()],
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'Workspace notes are not available on this chain',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(featureFlagService.isFeatureEnabled).toHaveBeenCalledWith(
        chainId,
        'WORKSPACE_NOTES',
      );
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
    });

    it('returns hidden notes and asks the repository withText false when the plan is not granted', async () => {
      const note: FoundSpaceTransactionNote = {
        ...spaceTransactionNoteBuilder()
          .with('spaceId', spaceId)
          .with('createdBy', userId)
          .build(),
        note: null,
      };
      entitlements.assertFeatureGranted.mockRejectedValue(
        new FeatureNotGrantedError('workspace_notes'),
      );
      notesRepository.findByTransactions.mockResolvedValue([note]);

      await expect(
        target.findNotes({
          spaceId,
          chainId: note.chainId,
          safeTxHashes: [note.safeTxHash],
          authPayload,
        }),
      ).resolves.toStrictEqual({
        notes: [
          {
            chainId: note.chainId,
            safeTxHash: note.safeTxHash,
            hidden: true,
            text: null,
            author: null,
            createdAt: null,
            isMine: false,
          },
        ],
      });
      expect(entitlements.assertFeatureGranted).toHaveBeenCalledWith({
        spaceId,
        featureKey: 'workspace_notes',
      });
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId: note.chainId,
        safeTxHashes: [note.safeTxHash],
        withText: false,
        withSafeAddress: true,
      });
    });

    it('fails, without a lookup, when the plan check fails for another reason', async () => {
      const error = new Error(faker.lorem.sentence());
      entitlements.assertFeatureGranted.mockRejectedValue(error);

      await expect(
        target.findNotes({
          spaceId,
          chainId: faker.string.numeric(),
          safeTxHashes: [safeTxHashBuilder()],
          authPayload,
        }),
      ).rejects.toBe(error);
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
    });

    it('rejects a non-member', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(
        target.findNotes({
          spaceId,
          chainId: faker.string.numeric(),
          safeTxHashes: [safeTxHashBuilder()],
          authPayload,
        }),
      ).rejects.toThrow(
        new HttpExceptionNoLog(
          'User is not a member of this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
    });

    it('drops a note whose Safe is not in the Workspace', async () => {
      const note = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .build();
      notesRepository.findByTransactions.mockResolvedValue([note]);
      spaceSafesRepository.existsInSpace.mockResolvedValue(false);

      await expect(
        target.findNotes({
          spaceId,
          chainId: note.chainId,
          safeTxHashes: [note.safeTxHash],
          authPayload,
        }),
      ).resolves.toStrictEqual({ notes: [] });
      expect(spaceSafesRepository.existsInSpace).toHaveBeenCalledWith({
        spaceId,
        chainId: note.chainId,
        address: note.safeAddress,
      });
    });

    it('checks each Safe once, whatever its number of notes and the casing of its address', async () => {
      const chainId = faker.string.numeric();
      const [safe, otherSafe] = Array.from({ length: 2 }, () =>
        getAddress(faker.finance.ethereumAddress()),
      );
      const notes = [
        safe,
        `0x${safe.slice(2).toLowerCase()}` as const,
        otherSafe,
      ].map((safeAddress) =>
        spaceTransactionNoteBuilder()
          .with('spaceId', spaceId)
          .with('chainId', chainId)
          .with('safeAddress', safeAddress)
          .build(),
      );
      notesRepository.findByTransactions.mockResolvedValue(notes);
      spaceSafesRepository.existsInSpace.mockImplementation(({ address }) =>
        Promise.resolve(address === safe),
      );

      const result = await target.findNotes({
        spaceId,
        chainId,
        safeTxHashes: notes.map(({ safeTxHash }) => safeTxHash),
        authPayload,
      });

      expect(result.notes.map(({ safeTxHash }) => safeTxHash)).toStrictEqual(
        notes.slice(0, 2).map(({ safeTxHash }) => safeTxHash),
      );
      expect(spaceSafesRepository.existsInSpace).toHaveBeenCalledTimes(2);
    });

    it('sets isMine only on the caller’s own note', async () => {
      const chainId = faker.string.numeric();
      const [mine, theirs] = [userId, userId + 1].map((createdBy) =>
        spaceTransactionNoteBuilder()
          .with('spaceId', spaceId)
          .with('chainId', chainId)
          .with('createdBy', createdBy)
          .build(),
      );
      notesRepository.findByTransactions.mockResolvedValue([mine, theirs]);

      const { notes } = await target.findNotes({
        spaceId,
        chainId,
        safeTxHashes: [mine.safeTxHash, theirs.safeTxHash],
        authPayload,
      });

      expect(notes.map(({ isMine }) => isMine)).toStrictEqual([true, false]);
    });

    it('returns the author’s name when the author is an active member, and null otherwise', async () => {
      const chainId = faker.string.numeric();
      const authorId = userId + 1;
      const formerAuthorId = userId + 2;
      const member = author(authorId).build();
      const [byMember, byFormerMember] = [authorId, formerAuthorId].map(
        (createdBy) =>
          spaceTransactionNoteBuilder()
            .with('spaceId', spaceId)
            .with('chainId', chainId)
            .with('createdBy', createdBy)
            .build(),
      );
      notesRepository.findByTransactions.mockResolvedValue([
        byMember,
        byFormerMember,
      ]);
      membersRepository.find.mockResolvedValue([member]);

      const { notes } = await target.findNotes({
        spaceId,
        chainId,
        safeTxHashes: [byMember.safeTxHash, byFormerMember.safeTxHash],
        authPayload,
      });

      expect(notes.map(({ author }) => author)).toStrictEqual([
        member.name,
        null,
      ]);
      expect(membersRepository.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            space: { id: spaceId },
            status: 'ACTIVE',
          }),
        }),
      );
    });
  });

  describe('deleteNote', () => {
    function storedNote(
      overrides: Partial<FoundSpaceTransactionNote> = {},
    ): FoundSpaceTransactionNote {
      return {
        ...spaceTransactionNoteBuilder()
          .with('spaceId', spaceId)
          .with('createdBy', userId)
          .with('createdAt', new Date())
          .build(),
        note: null,
        ...overrides,
      };
    }

    function deleteArgs(
      note: FoundSpaceTransactionNote,
    ): Parameters<SpaceTransactionNotesService['deleteNote']>[0] {
      return {
        spaceId,
        chainId: note.chainId,
        safeTxHash: note.safeTxHash,
        authPayload,
      };
    }

    it('rejects a chain without Workspace notes before reading the note', async () => {
      const note = storedNote();
      featureFlagService.isFeatureEnabled.mockResolvedValue(false);

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        new HttpExceptionNoLog(
          'Workspace notes are not available on this chain',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(featureFlagService.isFeatureEnabled).toHaveBeenCalledWith(
        note.chainId,
        'WORKSPACE_NOTES',
      );
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
      expect(notesRepository.delete).not.toHaveBeenCalled();
    });

    it('rejects a non-author with 403', async () => {
      const note = storedNote({ createdBy: userId + 1 });
      notesRepository.findByTransactions.mockResolvedValue([note]);

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        new HttpExceptionNoLog(
          'Only its author can delete a Workspace note',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(notesRepository.delete).not.toHaveBeenCalled();
    });

    it('rejects after the window with 403', async () => {
      const note = storedNote();
      vi.useFakeTimers({
        now: note.createdAt.getTime() + DELETE_WINDOW_MS + 1_000,
      });
      notesRepository.findByTransactions.mockResolvedValue([note]);

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        new HttpExceptionNoLog(
          'This Workspace note can no longer be deleted',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(notesRepository.delete).not.toHaveBeenCalled();
    });

    it('rejects with 403 once the transaction is executed', async () => {
      const note = storedNote();
      notesRepository.findByTransactions.mockResolvedValue([note]);
      safeRepository.getMultiSigTransaction.mockResolvedValue(
        multisigTransactionBuilder().with('isExecuted', true).build(),
      );

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        new HttpExceptionNoLog(
          'A Workspace note on an executed transaction cannot be deleted',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(safeRepository.getMultiSigTransaction).toHaveBeenCalledWith({
        chainId: note.chainId,
        safeTransactionHash: note.safeTxHash,
      });
      expect(notesRepository.delete).not.toHaveBeenCalled();
    });

    it('allows the author one second before the window closes', async () => {
      const note = storedNote();
      vi.useFakeTimers({
        now: note.createdAt.getTime() + DELETE_WINDOW_MS - 1_000,
      });
      notesRepository.findByTransactions.mockResolvedValue([note]);

      await target.deleteNote(deleteArgs(note));

      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId: note.chainId,
        safeTxHashes: [note.safeTxHash],
        withText: false,
        withSafeAddress: true,
      });
      expect(notesRepository.delete).toHaveBeenCalledWith({
        spaceId,
        spaceUuid,
        actorUserId: userId,
        id: note.id,
      });
    });

    it('returns 404 when the transaction has no note in this Workspace', async () => {
      const note = storedNote();
      notesRepository.findByTransactions.mockResolvedValue([]);

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        expect.objectContaining({ status: HttpStatus.NOT_FOUND }),
      );
    });

    it('returns 403 for a note whose Safe left the Workspace, before checking the plan', async () => {
      const note = storedNote();
      notesRepository.findByTransactions.mockResolvedValue([note]);
      spaceSafesRepository.existsInSpace.mockResolvedValue(false);

      await expect(target.deleteNote(deleteArgs(note))).rejects.toThrow(
        new HttpExceptionNoLog(
          'Safe is not in this workspace',
          HttpStatus.FORBIDDEN,
        ),
      );
      expect(spaceSafesRepository.existsInSpace).toHaveBeenCalledWith({
        spaceId,
        chainId: note.chainId,
        address: note.safeAddress,
      });
      expect(entitlements.assertFeatureGranted).not.toHaveBeenCalled();
    });

    it('rejects with 402 when the plan is not granted', async () => {
      const note = storedNote();
      notesRepository.findByTransactions.mockResolvedValue([note]);
      entitlements.assertFeatureGranted.mockRejectedValue(
        new FeatureNotGrantedError('workspace_notes'),
      );

      await expect(target.deleteNote(deleteArgs(note))).rejects.toBeInstanceOf(
        FeatureNotGrantedError,
      );
      expect(notesRepository.delete).not.toHaveBeenCalled();
    });

    it('rejects a non-member before looking the note up', async () => {
      membersRepository.findOne.mockResolvedValue(null);

      await expect(target.deleteNote(deleteArgs(storedNote()))).rejects.toThrow(
        expect.objectContaining({ status: HttpStatus.FORBIDDEN }),
      );
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
    });
  });

  describe('attachToQueue', () => {
    const safeAddress = getAddress(faker.finance.ethereumAddress());

    function transactionItem(safeTxHash: Hex): TransactionQueuedItem {
      return new TransactionQueuedItem(
        new Transaction(
          `multisig_${safeAddress}_${safeTxHash}`,
          Date.now(),
          TransactionStatus.AwaitingConfirmations,
          transferTransactionInfoBuilder().build(),
          new MultisigExecutionInfo(
            faker.number.int({ min: 0, max: 1_000 }),
            faker.number.int({ min: 2, max: 10 }),
            faker.number.int({ min: 0, max: 1 }),
            [new AddressInfo(safeAddress)],
          ),
        ),
        ConflictType.None,
      );
    }

    it('gives every transaction a null note, without a lookup, when no chain has Workspace notes', async () => {
      featureFlagService.isFeatureEnabled.mockResolvedValue(false);
      const chainId = faker.string.numeric();
      const item = transactionItem(safeTxHashBuilder());

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: { [safeAddress]: { [chainId]: [item] } },
      });

      expect(results).toStrictEqual({
        [safeAddress]: {
          [chainId]: [
            new SpaceTransactionQueuedItem(
              item.transaction,
              ConflictType.None,
              null,
            ),
          ],
        },
      });
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
    });

    it('looks up notes only on the chains that have Workspace notes', async () => {
      const [onChain, offChain] = faker.helpers.uniqueArray(
        () => faker.string.numeric({ length: 6 }),
        2,
      );
      const [onHash, offHash] = [safeTxHashBuilder(), safeTxHashBuilder()];
      const [onItem, offItem] = [onHash, offHash].map(transactionItem);
      const onNote = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', onChain)
        .with('safeAddress', safeAddress)
        .with('safeTxHash', onHash)
        .build();
      featureFlagService.isFeatureEnabled.mockImplementation((chainId) =>
        Promise.resolve(chainId === onChain),
      );
      notesRepository.findByTransactions.mockResolvedValue([onNote]);

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: {
          [safeAddress]: { [onChain]: [onItem], [offChain]: [offItem] },
        },
      });

      expect(featureFlagService.isFeatureEnabled).toHaveBeenCalledWith(
        offChain,
        'WORKSPACE_NOTES',
      );
      expect(notesRepository.findByTransactions).toHaveBeenCalledTimes(1);
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId: onChain,
        safeTxHashes: [onHash],
        withText: true,
        withSafeAddress: false,
      });
      expect(results[safeAddress][onChain]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          onItem.transaction,
          ConflictType.None,
          expect.objectContaining({ safeTxHash: onHash, text: onNote.note }),
        ),
      ]);
      expect(results[safeAddress][offChain]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          offItem.transaction,
          ConflictType.None,
          null,
        ),
      ]);
    });

    it('keeps the queue, with null notes, when the chain lookup fails', async () => {
      const chainId = faker.string.numeric({ length: 6 });
      const item = transactionItem(safeTxHashBuilder());
      const error = new Error(faker.lorem.sentence());
      featureFlagService.isFeatureEnabled.mockRejectedValue(error);

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: { [safeAddress]: { [chainId]: [item] } },
      });

      expect(results[safeAddress][chainId]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          item.transaction,
          ConflictType.None,
          null,
        ),
      ]);
      expect(notesRepository.findByTransactions).not.toHaveBeenCalled();
      expect(loggingService.error).toHaveBeenCalledWith({
        message: 'Workspace notes not attached to the queue',
        spaceId,
        error: error.message,
      });
    });

    it('keeps the queue, with null notes, when the notes lookup fails', async () => {
      const chainId = faker.string.numeric({ length: 6 });
      const item = transactionItem(safeTxHashBuilder());
      const error = new Error(faker.lorem.sentence());
      notesRepository.findByTransactions.mockRejectedValue(error);

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: { [safeAddress]: { [chainId]: [item] } },
      });

      expect(results).toStrictEqual({
        [safeAddress]: {
          [chainId]: [
            new SpaceTransactionQueuedItem(
              item.transaction,
              ConflictType.None,
              null,
            ),
          ],
        },
      });
      expect(loggingService.error).toHaveBeenCalledWith({
        message: 'Workspace notes not attached to the queue',
        spaceId,
        error: error.message,
      });
    });

    it('looks up the notes of a chain once, across its Safes', async () => {
      const chainId = faker.string.numeric({ length: 6 });
      const otherSafeAddress = getAddress(faker.finance.ethereumAddress());
      const [hash, otherHash] = [safeTxHashBuilder(), safeTxHashBuilder()];
      const [item, otherItem] = [hash, otherHash].map(transactionItem);
      const otherNote = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', chainId)
        .with('safeAddress', otherSafeAddress)
        .with('safeTxHash', otherHash)
        .build();
      notesRepository.findByTransactions.mockResolvedValue([otherNote]);

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: {
          [safeAddress]: { [chainId]: [item] },
          [otherSafeAddress]: { [chainId]: [otherItem] },
        },
      });

      expect(notesRepository.findByTransactions).toHaveBeenCalledTimes(1);
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId,
        safeTxHashes: [hash, otherHash],
        withText: true,
        withSafeAddress: false,
      });
      expect(results[safeAddress][chainId]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          item.transaction,
          ConflictType.None,
          null,
        ),
      ]);
      expect(results[otherSafeAddress][chainId]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          otherItem.transaction,
          ConflictType.None,
          expect.objectContaining({
            safeTxHash: otherHash,
            text: otherNote.note,
          }),
        ),
      ]);
    });

    it('attaches notes per chain and keeps label and conflict header items', async () => {
      const [chainA, chainB] = faker.helpers.uniqueArray(
        () => faker.string.numeric({ length: 6 }),
        2,
      );
      const [hashA1, hashA2, hashB] = [
        safeTxHashBuilder(),
        safeTxHashBuilder(),
        safeTxHashBuilder(),
      ];
      const label = new LabelQueuedItem(LabelItem.Next);
      const conflictHeader = new ConflictHeaderQueuedItem(
        faker.number.int({ min: 0, max: 1_000 }),
      );
      const [itemA1, itemA2, itemB] = [hashA1, hashA2, hashB].map(
        transactionItem,
      );
      const noteA1 = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', chainA)
        .with('safeAddress', safeAddress)
        .with('safeTxHash', hashA1)
        .build();
      const noteB = spaceTransactionNoteBuilder()
        .with('spaceId', spaceId)
        .with('chainId', chainB)
        .with('safeAddress', safeAddress)
        .with('safeTxHash', hashB)
        .build();
      notesRepository.findByTransactions.mockImplementation((args) =>
        Promise.resolve(args.chainId === chainA ? [noteA1] : [noteB]),
      );

      const results = await target.attachToQueue({
        spaceId,
        userId,
        results: {
          [safeAddress]: {
            [chainA]: [label, conflictHeader, itemA1, itemA2],
            [chainB]: [itemB],
          },
        },
      });

      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId: chainA,
        safeTxHashes: [hashA1, hashA2],
        withText: true,
        withSafeAddress: false,
      });
      expect(notesRepository.findByTransactions).toHaveBeenCalledWith({
        spaceId,
        chainId: chainB,
        safeTxHashes: [hashB],
        withText: true,
        withSafeAddress: false,
      });
      const [first, second, third, fourth] = results[safeAddress][chainA];
      expect(first).toBe(label);
      expect(second).toBe(conflictHeader);
      expect(third).toStrictEqual(
        new SpaceTransactionQueuedItem(
          itemA1.transaction,
          ConflictType.None,
          expect.objectContaining({ safeTxHash: hashA1, text: noteA1.note }),
        ),
      );
      expect(fourth).toStrictEqual(
        new SpaceTransactionQueuedItem(
          itemA2.transaction,
          ConflictType.None,
          null,
        ),
      );
      expect(results[safeAddress][chainB]).toStrictEqual([
        new SpaceTransactionQueuedItem(
          itemB.transaction,
          ConflictType.None,
          expect.objectContaining({ safeTxHash: hashB, text: noteB.note }),
        ),
      ]);
    });
  });
});
