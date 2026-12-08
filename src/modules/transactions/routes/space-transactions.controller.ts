// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { FeatureNotGrantedExceptionFilter } from '#/modules/entitlements/domain/exception-filters/feature-not-granted.exception-filter';
import { MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP } from '#/modules/space-transaction-notes/domain/entities/space-transaction-note.entity';
import type { Space } from '#/modules/spaces/domain/entities/space.entity';
import {
  SPACE_QUEUE_SEARCH_MAX_LENGTH,
  SpaceQueueChainIdsSchema,
  SpaceQueueLimitSchema,
  SpaceQueueSearchSchema,
  SpaceQueueSignersSchema,
  SpaceQueueStatus,
  type SpaceQueueStatuses,
  SpaceQueueStatusesSchema,
} from '#/modules/transactions/routes/entities/schemas/space-queue-filters.schema';
import {
  WorkspaceNoteSafeTxHashSchema,
  WorkspaceNotesSafeTxHashesSchema,
} from '#/modules/transactions/routes/entities/schemas/workspace-notes-query.schema';
import {
  SpaceProposeTransactionDto,
  SpaceProposeTransactionDtoSchema,
} from '#/modules/transactions/routes/entities/space-propose-transaction.dto.entity';
import { SpaceProposedTransaction } from '#/modules/transactions/routes/entities/space-proposed-transaction.entity';
import { SpaceQueuedItemPage } from '#/modules/transactions/routes/entities/space-queued-item-page.entity';
import { WorkspaceNotesDto } from '#/modules/transactions/routes/entities/workspace-note.dto.entity';
import { WorkspaceNotesRateLimitGuard } from '#/modules/transactions/routes/guards/workspace-notes-rate-limit.guard';
import { WorkspaceNotesRouteGuard } from '#/modules/transactions/routes/guards/workspace-notes-route.guard';
import { SpaceTransactionNotesService } from '#/modules/transactions/routes/space-transaction-notes.service';
import { SpaceTransactionsService } from '#/modules/transactions/routes/space-transactions.service';
import { Auth } from '#/routes/common/auth/auth.decorator';
import { SpaceIdPipe } from '#/routes/common/pipes/space-id.pipe';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { BooleanStringSchema } from '#/validation/entities/schemas/boolean-string.schema';
import {
  type Caip10Addresses,
  Caip10AddressesSchema,
} from '#/validation/entities/schemas/caip-10-addresses.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('transactions')
@Controller({
  path: 'spaces/:spaceId/transactions',
  version: '1',
})
@UseGuards(AuthGuard)
export class SpaceTransactionsController {
  public constructor(
    private readonly spaceTransactionsService: SpaceTransactionsService,
    private readonly spaceTransactionNotesService: SpaceTransactionNotesService,
  ) {}

  @ApiOperation({
    summary: 'Get the transaction queue of a Space',
    description:
      'Retrieves the pending transactions of every Safe in a Space, across chains, in nonce order. Results are keyed by Safe address and then by chain ID. The queue is read up to a maximum number of queue service pages; `count` is the size of the whole queue. The filters narrow `results`; `counts` are faceted, each applying every filter but its own. A matching transaction is returned with the rest of its conflict group and its label.',
  })
  @ApiParam({ name: 'spaceId', type: 'string', description: 'Space UUID' })
  @ApiQuery({
    name: 'status',
    required: false,
    isArray: true,
    enum: Object.values(SpaceQueueStatus),
    description:
      'Keep the transactions with one of these statuses, comma-separated. `sign` is a transaction one of the caller wallets still has to sign.',
    example: 'sign,execute',
  })
  @ApiQuery({
    name: 'safes',
    type: String,
    required: false,
    description:
      'Keep the transactions of these Safes, comma-separated as `{chainId}:{safeAddress}`',
    example: '11155111:0x0000000000000000000000000000000000000000',
  })
  @ApiQuery({
    name: 'chainIds',
    type: String,
    required: false,
    description: 'Keep the transactions on these chains, comma-separated',
    example: '1,137',
  })
  @ApiQuery({
    name: 'signers',
    type: String,
    required: false,
    description:
      'Keep the transactions still awaiting a signature from one of these addresses, comma-separated',
    example: '0x0000000000000000000000000000000000000000',
  })
  @ApiQuery({
    name: 'conflicting',
    type: Boolean,
    required: false,
    description: 'Keep the transactions sharing their nonce with another',
  })
  @ApiQuery({
    name: 'stale',
    type: Boolean,
    required: false,
    description: 'Keep the transactions proposed more than 7 days ago',
  })
  @ApiQuery({
    name: 'search',
    type: String,
    required: false,
    description: `Keep the transactions whose Safe (address or Space address book name), network name, status, or a signer still to sign (address or name) contains this text, ignoring case. Unlike the filters, it narrows every count. At most ${SPACE_QUEUE_SEARCH_MAX_LENGTH} characters.`,
    example: 'treasury',
  })
  @ApiQuery({
    name: 'limit',
    type: Number,
    required: false,
    minimum: 1,
    description:
      'Return only the first transactions of the queue, by nonce across every Safe (not by age), up to the transactions an unlimited request returns. Without a filter or `search`, only that many are read: `counts` cover only those, and a conflict group cut by the limit is returned in part. With a filter or `search`, the whole queue is read and filtered first, so `counts` cover the whole queue and a conflict group is kept whole, which can return a few more than `limit`. `count` is always the size of the whole queue.',
    example: 4,
  })
  @ApiOkResponse({
    type: SpaceQueuedItemPage,
    description: 'Queue of the Safes in the Space',
  })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse({ description: 'Not a member of this Space' })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @ApiUnprocessableEntityResponse({
    description:
      'Unknown status, invalid CAIP-10 address, chain ID or signer address, non-boolean flag, too long search or invalid limit',
  })
  @Get('queued')
  public async getTransactionQueue(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Auth() authPayload: AuthPayload,
    @Query('status', new ValidationPipe(SpaceQueueStatusesSchema.optional()))
    statuses?: SpaceQueueStatuses,
    @Query('safes', new ValidationPipe(Caip10AddressesSchema.optional()))
    safes?: Caip10Addresses,
    @Query('chainIds', new ValidationPipe(SpaceQueueChainIdsSchema.optional()))
    chainIds?: Array<string>,
    @Query('signers', new ValidationPipe(SpaceQueueSignersSchema.optional()))
    signers?: Array<Address>,
    @Query('conflicting', new ValidationPipe(BooleanStringSchema.optional()))
    conflicting?: boolean,
    @Query('stale', new ValidationPipe(BooleanStringSchema.optional()))
    stale?: boolean,
    @Query('search', new ValidationPipe(SpaceQueueSearchSchema.optional()))
    search?: string,
    @Query('limit', new ValidationPipe(SpaceQueueLimitSchema.optional()))
    limit?: number,
  ): Promise<SpaceQueuedItemPage> {
    return await this.spaceTransactionsService.getTransactionQueue({
      spaceId,
      authPayload,
      filters: {
        statuses,
        safes: safes?.map(({ chainId, address }) => ({
          chainId,
          safeAddress: address,
        })),
        chainIds,
        signers,
        conflicting,
        stale,
      },
      search,
      limit,
    });
  }

  @ApiOperation({
    summary: 'Propose a transaction with a Workspace note',
    description:
      'Proposes a transaction of a Safe in the Space, as `POST /v1/chains/:chainId/transactions/:safeAddress/propose` does, and saves `workspaceNote` on it: a note only the members of the Space can read. For a nested proposal the note goes on the child transaction only, the one the parent approves with `approveHash`. With a note, `sender` must be a wallet of the caller, and the hash and signature are verified whatever the verification flags. Every check runs before the proposal. Once the transaction is proposed, a note that cannot be saved is returned as a null `workspaceNote`, not as an error.',
  })
  @ApiParam({ name: 'spaceId', type: 'string', description: 'Space UUID' })
  @ApiParam({ name: 'chainId', type: 'string' })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'The Safe proposing the transaction',
  })
  @ApiBody({ type: SpaceProposeTransactionDto })
  @ApiOkResponse({
    type: SpaceProposedTransaction,
    description: 'The proposed transaction, with the outcome of its note',
  })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiResponse({
    status: HttpStatus.PAYMENT_REQUIRED,
    description:
      'A note was sent and the Space has no workspace_notes entitlement. The body carries `{ code: "FEATURE_NOT_GRANTED", feature }`',
  })
  @ApiForbiddenResponse({
    description:
      'Not a member of this Space, the Safe (the child Safe of a nested proposal) is not in it, the sender is not a wallet of the caller, the parent Safe of a nested proposal does not own the child, or Workspace notes are disabled',
  })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @ApiConflictResponse({
    description: 'The transaction already has a Workspace note',
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Invalid proposal, note or address, a safeTxHash or signature that does not verify, an unsigned proposal whose sender is not an owner or delegate, or a nested proposal not approved with `approveHash`',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Rate limit reached. Every Workspace proposal counts, with or without a note, per client IP',
  })
  @HttpCode(HttpStatus.OK)
  @UseGuards(WorkspaceNotesRouteGuard, WorkspaceNotesRateLimitGuard)
  @UseFilters(FeatureNotGrantedExceptionFilter)
  @Post(':chainId/:safeAddress/propose')
  public async proposeTransaction(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Body(new ValidationPipe(SpaceProposeTransactionDtoSchema))
    dto: SpaceProposeTransactionDto,
    @Auth() authPayload: AuthPayload,
  ): Promise<SpaceProposedTransaction> {
    return await this.spaceTransactionNotesService.propose({
      spaceId,
      chainId,
      safeAddress,
      dto,
      authPayload,
    });
  }

  @ApiOperation({
    summary: 'Get the Workspace notes of transactions',
    description:
      'Returns the Workspace notes on these transactions of Safes in the Space. A transaction without a note is left out. When the Space has no workspace_notes entitlement, each note comes back hidden: it shows that a note exists, with no text, author or time.',
  })
  @ApiParam({ name: 'spaceId', type: 'string', description: 'Space UUID' })
  @ApiQuery({ name: 'chainId', type: String, required: true })
  @ApiQuery({
    name: 'safeTxHashes',
    type: String,
    required: true,
    description: `The safeTxHashes, comma-separated, at most ${MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP}`,
  })
  @ApiOkResponse({ type: WorkspaceNotesDto })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiForbiddenResponse({
    description: 'Not a member of this Space, or Workspace notes are disabled',
  })
  @ApiNotFoundResponse({ description: 'Space not found' })
  @ApiUnprocessableEntityResponse({
    description: `Invalid chain ID or safeTxHash, or more than ${MAX_SAFE_TX_HASHES_PER_NOTE_LOOKUP} safeTxHashes`,
  })
  @UseGuards(WorkspaceNotesRouteGuard)
  @Get('notes')
  public async getNotes(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Query('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Query('safeTxHashes', new ValidationPipe(WorkspaceNotesSafeTxHashesSchema))
    safeTxHashes: Array<Hex>,
    @Auth() authPayload: AuthPayload,
  ): Promise<WorkspaceNotesDto> {
    return await this.spaceTransactionNotesService.findNotes({
      spaceId,
      chainId,
      safeTxHashes,
      authPayload,
    });
  }

  @ApiOperation({
    summary: 'Delete a Workspace note',
    description:
      'Deletes the Workspace note on this transaction. For a nested proposal, that is the note on the child transaction. Only its author may, and only within the delete window after writing it. The transaction cannot get a new note afterwards.',
  })
  @ApiParam({ name: 'spaceId', type: 'string', description: 'Space UUID' })
  @ApiParam({ name: 'chainId', type: 'string' })
  @ApiParam({ name: 'safeTxHash', type: 'string' })
  @ApiNoContentResponse({ description: 'Note deleted' })
  @ApiBadRequestResponse({ description: 'Invalid space identifier' })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  @ApiResponse({
    status: HttpStatus.PAYMENT_REQUIRED,
    description:
      'The Space has no workspace_notes entitlement. The body carries `{ code: "FEATURE_NOT_GRANTED", feature }`',
  })
  @ApiForbiddenResponse({
    description:
      'Not a member of this Space, the Safe is no longer in it, not the author of the note, the delete window has passed, or Workspace notes are disabled',
  })
  @ApiNotFoundResponse({
    description: 'Space not found, or the transaction has no Workspace note',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chain ID or safeTxHash',
  })
  @ApiTooManyRequestsResponse({
    description:
      'Rate limit reached. Note deletions are counted per client IP, apart from proposals',
  })
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(WorkspaceNotesRouteGuard, WorkspaceNotesRateLimitGuard)
  @UseFilters(FeatureNotGrantedExceptionFilter)
  @Delete('notes/:chainId/:safeTxHash')
  public async deleteNote(
    @Param('spaceId', SpaceIdPipe) spaceId: Space['id'],
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeTxHash', new ValidationPipe(WorkspaceNoteSafeTxHashSchema))
    safeTxHash: Hex,
    @Auth() authPayload: AuthPayload,
  ): Promise<void> {
    await this.spaceTransactionNotesService.deleteNote({
      spaceId,
      chainId,
      safeTxHash,
      authPayload,
    });
  }
}
