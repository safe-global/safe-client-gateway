// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseBoolPipe,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address } from 'viem';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { AddConfirmationDto } from '#/modules/transactions/routes/entities/add-confirmation.dto';
import { CreationTransaction } from '#/modules/transactions/routes/entities/creation-transaction.entity';
import { DeleteTransactionDto } from '#/modules/transactions/routes/entities/delete-transaction.dto.entity';
import type { IncomingTransfer } from '#/modules/transactions/routes/entities/incoming-transfer.entity';
import { IncomingTransferPage } from '#/modules/transactions/routes/entities/incoming-transfer-page.entity';
import type { ModuleTransaction } from '#/modules/transactions/routes/entities/module-transaction.entity';
import { ModuleTransactionPage } from '#/modules/transactions/routes/entities/module-transaction-page.entity';
import type { MultisigTransaction } from '#/modules/transactions/routes/entities/multisig-transaction.entity';
import { MultisigTransactionPage } from '#/modules/transactions/routes/entities/multisig-transaction-page.entity';
import { PreviewTransactionDto } from '#/modules/transactions/routes/entities/preview-transaction.dto.entity';
import { ProposeTransactionDto } from '#/modules/transactions/routes/entities/propose-transaction.dto.entity';
import type { QueuedItem } from '#/modules/transactions/routes/entities/queued-item.entity';
import { QueuedItemPage } from '#/modules/transactions/routes/entities/queued-item-page.entity';
import { AddConfirmationDtoSchema } from '#/modules/transactions/routes/entities/schemas/add-confirmation.dto.schema';
import { DeleteTransactionDtoSchema } from '#/modules/transactions/routes/entities/schemas/delete-transaction.dto.schema';
import { PreviewTransactionDtoSchema } from '#/modules/transactions/routes/entities/schemas/preview-transaction.dto.schema';
import { ProposeTransactionDtoSchema } from '#/modules/transactions/routes/entities/schemas/propose-transaction.dto.schema';
import { TransactionIdSchema } from '#/modules/transactions/routes/entities/schemas/transaction-id.schema';
import { TransactionDetails } from '#/modules/transactions/routes/entities/transaction-details/transaction-details.entity';
import type { TransactionItem } from '#/modules/transactions/routes/entities/transaction-item.entity';
import { TransactionItemPage } from '#/modules/transactions/routes/entities/transaction-item-page.entity';
import { TransactionPreview } from '#/modules/transactions/routes/entities/transaction-preview.entity';
import { TransferTransactionItemPage } from '#/modules/transactions/routes/entities/transfer-transaction-item-page.entity';
import { TransactionsService } from '#/modules/transactions/routes/transactions.service';
import { RouteUrlDecorator } from '#/routes/common/decorators/route.url.decorator';
import type { Page } from '#/routes/common/entities/page.entity';
import type { PaginationData } from '#/routes/common/pagination/pagination.data';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { BooleanStringSchema } from '#/validation/entities/schemas/boolean-string.schema';
import { DateStringSchema } from '#/validation/entities/schemas/date-string.schema';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';
import { PaginationCursorSchema } from '#/validation/entities/schemas/pagination-cursor.schema';
import { TimezoneSchema } from '#/validation/entities/schemas/timezone.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('transactions')
@Controller({
  path: '',
  version: '1',
})
export class TransactionsController {
  constructor(private readonly transactionsService: TransactionsService) {}

  @ApiOperation({
    summary: 'Get transaction details',
    description:
      'Retrieves detailed information about a specific transaction by its ID, including execution status, confirmations, and decoded transaction data.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the transaction exists',
    example: '1',
  })
  @ApiParam({
    name: 'id',
    type: 'string',
    description:
      'Transaction ID (safe transaction hash or multisig transaction ID)',
    example: 'multisig_0x1234567890123456789012345678901234567890_0x5678...',
  })
  @ApiOkResponse({
    type: TransactionDetails,
    description: 'Transaction details retrieved successfully',
  })
  @ApiNotFoundResponse({
    description: 'Transaction not found',
  })
  @Get(`chains/:chainId/transactions/:id`)
  getTransactionById(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('id', new ValidationPipe(TransactionIdSchema)) id: string,
  ): Promise<TransactionDetails> {
    return this.transactionsService.getById({
      chainId,
      txId: id,
    });
  }

  @ApiOperation({
    summary: 'Get multisig transactions',
    description:
      'Retrieves a paginated list of executed multisig transactions for a Safe with optional filtering by execution date, recipient, value and nonce. Pending transactions are served by /transactions/queued.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'execution_date__gte',
    required: false,
    type: String,
    description:
      'Filter by execution date greater than or equal to (ISO 8601 format)',
  })
  @ApiQuery({
    name: 'execution_date__lte',
    required: false,
    type: String,
    description:
      'Filter by execution date less than or equal to (ISO 8601 format)',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description: 'Filter by recipient address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'value',
    required: false,
    type: String,
    description:
      'Filter by transaction value in ether, as a decimal (e.g. 1.5), converted to wei',
  })
  @ApiQuery({
    name: 'nonce',
    required: false,
    type: String,
    description: 'Filter by transaction nonce',
  })
  @ApiQuery({
    name: 'executed',
    required: false,
    type: Boolean,
    deprecated: true,
    description:
      'Deprecated: accepted for compatibility and has no effect. Only executed transactions are returned; pending ones are served by /transactions/queued.',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiOkResponse({
    type: MultisigTransactionPage,
    description: 'Paginated list of multisig transactions',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/safes/:safeAddress/multisig-transactions')
  getMultisigTransactions(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('execution_date__gte') executionDateGte?: string,
    @Query('execution_date__lte') executionDateLte?: string,
    @Query('to', new ValidationPipe(AddressSchema.optional()))
    to?: Address,
    @Query('value') value?: string,
    @Query('nonce') nonce?: string,
  ): Promise<Partial<Page<MultisigTransaction>>> {
    return this.transactionsService.getMultisigTransactions({
      chainId,
      routeUrl,
      paginationData,
      safeAddress,
      executionDateGte,
      executionDateLte,
      to,
      value,
      nonce,
    });
  }

  @ApiOperation({
    summary: 'Delete transaction',
    description:
      'Deletes a pending multisig transaction. Only the proposer or a Safe owner can delete a transaction.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the transaction exists',
    example: '1',
  })
  @ApiParam({
    name: 'safeTxHash',
    type: 'string',
    description: 'Safe transaction hash (0x prefixed hex string)',
  })
  @ApiBody({
    type: DeleteTransactionDto,
    description: 'Signature proving authorization to delete the transaction',
  })
  @ApiNoContentResponse({
    description: 'Transaction deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid signature or unauthorized deletion attempt',
  })
  @ApiNotFoundResponse({
    description: 'Transaction not found',
  })
  @Delete('chains/:chainId/transactions/:safeTxHash')
  deleteTransaction(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeTxHash', new ValidationPipe(HexSchema)) safeTxHash: string,
    @Body(new ValidationPipe(DeleteTransactionDtoSchema))
    deleteTransactionDto: DeleteTransactionDto,
  ): Promise<void> {
    return this.transactionsService.deleteTransaction({
      chainId,
      safeTxHash,
      signature: deleteTransactionDto.signature,
    });
  }

  @ApiOperation({
    summary: 'Get module transactions',
    description:
      'Retrieves a paginated list of module transactions for a Safe. Module transactions are executed directly by enabled modules without requiring owner signatures.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description: 'Filter by recipient address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'module',
    required: false,
    type: String,
    description: 'Filter by module address that executed the transaction',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiQuery({
    name: 'transaction_hash',
    required: false,
    type: String,
    description: 'Filter by specific transaction hash',
  })
  @ApiOkResponse({
    type: ModuleTransactionPage,
    description: 'Paginated list of module transactions',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/safes/:safeAddress/module-transactions')
  getModuleTransactions(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('to') to?: string,
    @Query('module') module?: string,
    @Query('transaction_hash') txHash?: string,
  ): Promise<Page<ModuleTransaction>> {
    return this.transactionsService.getModuleTransactions({
      chainId,
      routeUrl,
      safeAddress,
      to,
      txHash,
      module,
      paginationData,
    });
  }

  @ApiOperation({
    summary: 'Add transaction confirmation',
    description:
      'Adds a confirmation signature to a pending multisig transaction. Once enough confirmations are collected to meet the Safe threshold, the transaction can be executed.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeTxHash',
    type: 'string',
    description: 'Safe transaction hash (0x prefixed hex string)',
  })
  @ApiBody({
    type: AddConfirmationDto,
    description:
      'Confirmation signature from a Safe owner proving their approval of the transaction',
  })
  @ApiOkResponse({
    type: TransactionDetails,
    description: 'Transaction details with updated confirmation status',
  })
  @ApiBadRequestResponse({
    description: 'Confirmation already exists for this owner',
  })
  @ApiNotFoundResponse({
    description: 'Transaction not found',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chainId, safeTxHash, request body or signature',
  })
  @HttpCode(200)
  @Post('chains/:chainId/transactions/:safeTxHash/confirmations')
  addConfirmation(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeTxHash', new ValidationPipe(HexSchema)) safeTxHash: string,
    @Body(new ValidationPipe(AddConfirmationDtoSchema))
    addConfirmationDto: AddConfirmationDto,
  ): Promise<TransactionDetails> {
    return this.transactionsService.addConfirmation({
      chainId,
      safeTxHash,
      addConfirmationDto,
    });
  }

  @ApiOperation({
    summary: 'Get incoming transfers',
    description:
      'Retrieves a paginated list of incoming transfers to a Safe, including ETH and token transfers with optional filtering by date, value, token, and trust status.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'execution_date__gte',
    required: false,
    type: String,
    description:
      'Filter by execution date greater than or equal to (ISO 8601 format)',
  })
  @ApiQuery({
    name: 'execution_date__lte',
    required: false,
    type: String,
    description:
      'Filter by execution date less than or equal to (ISO 8601 format)',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description: 'Filter by recipient address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'value',
    required: false,
    type: String,
    description:
      "Filter by transfer value as a decimal (e.g. 1.5) in the units of token_address, or in ether without it, converted to the token's smallest unit",
  })
  @ApiQuery({
    name: 'token_address',
    required: false,
    type: String,
    description:
      'Filter by token contract address (0x prefixed hex string for ERC-20 tokens)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiQuery({
    name: 'trusted',
    required: false,
    type: Boolean,
    description:
      'Filter by trust status (true for trusted tokens, false for untrusted)',
  })
  @ApiOkResponse({
    type: IncomingTransferPage,
    description: 'Paginated list of incoming transfers',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/safes/:safeAddress/incoming-transfers')
  getIncomingTransfers(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
    @Query('trusted', new DefaultValuePipe(true), ParseBoolPipe)
    trusted: boolean,
    @Query('execution_date__gte') executionDateGte?: string,
    @Query('execution_date__lte') executionDateLte?: string,
    @Query('to', new ValidationPipe(AddressSchema.optional()))
    to?: Address,
    @Query('value') value?: string,
    @Query('token_address', new ValidationPipe(AddressSchema.optional()))
    tokenAddress?: Address,
  ): Promise<Partial<Page<IncomingTransfer>>> {
    return this.transactionsService.getIncomingTransfers({
      chainId,
      routeUrl,
      safeAddress,
      executionDateGte,
      executionDateLte,
      to,
      value,
      tokenAddress,
      paginationData,
      onlyTrusted: trusted,
    });
  }

  @ApiOperation({
    summary: 'Get outgoing transfers',
    description:
      'Retrieves native, ERC-20 and ERC-721 transfers sent by a Safe. Unlike multisig-transactions, `to` matches the recipient of each transfer rather than the target of the Safe transaction. Token transfers made inside batches are included; native transfers made inside batches are not available on chains indexed from events (most L2s). Only the newest 1000 transfers per direction and transfer type can be reached, so narrow with filters for older history. A page can hold fewer items than requested, or none, once untrusted transfers are dropped: keep following `next` until it is null.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'execution_date__gte',
    required: false,
    type: String,
    description:
      'Filter by execution date greater than or equal to (ISO 8601 UTC, e.g. 2024-01-01T00:00:00Z)',
  })
  @ApiQuery({
    name: 'execution_date__lte',
    required: false,
    type: String,
    description:
      'Filter by execution date less than or equal to (ISO 8601 UTC, e.g. 2024-01-01T00:00:00Z)',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    type: String,
    description:
      'Filter by transfer recipient address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'token_address',
    required: false,
    type: String,
    description: 'Filter by token contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiQuery({
    name: 'trusted',
    required: false,
    type: Boolean,
    description:
      'When true (default), ERC-20 transfers of untrusted tokens are omitted, since any token contract can emit a transfer the Safe never made. ERC-721 and native transfers are not filtered. ERC-20 transfers without value are always omitted.',
  })
  @ApiOkResponse({
    type: TransferTransactionItemPage,
    description: 'Paginated list of outgoing transfers',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chain ID, address, date, trusted flag or cursor',
  })
  @ApiNotFoundResponse({
    description: 'Safe or chain not found',
  })
  @Get('chains/:chainId/safes/:safeAddress/outgoing-transfers')
  getOutgoingTransfers(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
    @Query('trusted', new ValidationPipe(BooleanStringSchema.default(true)))
    trusted: boolean,
    @Query(
      'execution_date__gte',
      new ValidationPipe(DateStringSchema.optional()),
    )
    executionDateGte?: string,
    @Query(
      'execution_date__lte',
      new ValidationPipe(DateStringSchema.optional()),
    )
    executionDateLte?: string,
    @Query('to', new ValidationPipe(AddressSchema.optional()))
    to?: Address,
    @Query('token_address', new ValidationPipe(AddressSchema.optional()))
    tokenAddress?: Address,
  ): Promise<Partial<Page<TransactionItem>>> {
    return this.transactionsService.getOutgoingTransfers({
      chainId,
      routeUrl,
      safeAddress,
      executionDateGte,
      executionDateLte,
      to,
      tokenAddress,
      paginationData,
      onlyTrusted: trusted,
    });
  }

  @ApiOperation({
    summary: 'Preview transaction',
    description:
      'Simulates a transaction execution to preview its effects, including gas estimates, balance changes, and potential errors before actually proposing or executing it.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiBody({
    type: PreviewTransactionDto,
    description:
      'Transaction data to preview including recipient, value, data, and operation type',
  })
  @ApiOkResponse({
    type: TransactionPreview,
    description:
      'Transaction preview with simulation results, gas estimates, and potential effects',
  })
  @ApiBadRequestResponse({
    description: 'Invalid transaction data or simulation failed',
  })
  @ApiNotFoundResponse({
    description: 'Safe not found',
  })
  @HttpCode(200)
  @Post('chains/:chainId/transactions/:safeAddress/preview')
  previewTransaction(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Body(new ValidationPipe(PreviewTransactionDtoSchema))
    previewTransactionDto: PreviewTransactionDto,
  ): Promise<TransactionPreview> {
    return this.transactionsService.previewTransaction({
      chainId,
      safeAddress,
      previewTransactionDto,
    });
  }

  @ApiOperation({
    summary: 'Get transaction queue',
    description:
      'Retrieves a paginated list of queued (pending) transactions for a Safe that are waiting for execution, ordered by nonce.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiQuery({
    name: 'trusted',
    required: false,
    type: Boolean,
    deprecated: true,
    description:
      'Deprecated: accepted for compatibility and has no effect. The queue is served by the Safe Queue Service, which has no trust filter.',
  })
  @ApiOkResponse({
    type: QueuedItemPage,
    description: 'Paginated list of queued transactions',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/safes/:safeAddress/transactions/queued')
  getTransactionQueue(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
  ): Promise<Partial<Page<QueuedItem>>> {
    return this.transactionsService.getTransactionQueue({
      chainId,
      routeUrl,
      safeAddress,
      paginationData,
    });
  }

  @ApiOperation({
    summary: 'Get transaction history',
    description:
      'Retrieves a paginated list of executed transactions for a Safe, including multisig transactions, module transactions, and incoming transfers, ordered by execution date.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'timezone_offset',
    required: false,
    type: String,
    deprecated: true,
    description:
      'Deprecated: Timezone offset in milliseconds for date formatting (use timezone parameter instead)',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiQuery({
    name: 'timezone',
    required: false,
    type: String,
    description:
      'IANA timezone identifier for date formatting (e.g., "America/New_York")',
  })
  @ApiQuery({
    name: 'trusted',
    required: false,
    type: Boolean,
    description:
      'Filter by trust status (default: true, set to false to include untrusted transactions)',
  })
  @ApiQuery({
    name: 'imitation',
    required: false,
    type: Boolean,
    description:
      'Include imitation transactions in results (default: true, set to false to exclude)',
  })
  @ApiOkResponse({
    type: TransactionItemPage,
    description: 'Paginated list of historical transactions',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/safes/:safeAddress/transactions/history')
  getTransactionsHistory(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
    @Query('timezone_offset', new DefaultValuePipe(0), ParseIntPipe)
    timezoneOffsetMs: number,
    @Query('trusted', new DefaultValuePipe(true), ParseBoolPipe)
    trusted: boolean,
    @Query('imitation', new DefaultValuePipe(true), ParseBoolPipe)
    imitation: boolean,
    @Query('timezone', new ValidationPipe(TimezoneSchema.optional()))
    timezone?: string,
  ): Promise<Partial<TransactionItemPage>> {
    return this.transactionsService.getTransactionHistory({
      chainId,
      routeUrl,
      safeAddress,
      paginationData,
      timezoneOffsetMs,
      onlyTrusted: trusted,
      showImitations: imitation,
      timezone,
    });
  }

  @ApiOperation({
    summary: 'Propose transaction',
    description:
      'Proposes a new multisig transaction for a Safe. The transaction will be pending until enough owners sign it to reach the required threshold.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiBody({
    type: ProposeTransactionDto,
    description:
      'Transaction proposal including recipient, value, data, and initial signature',
  })
  @ApiOkResponse({
    type: TransactionDetails,
    description: 'Transaction proposed successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid transaction data',
  })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chainId, safeAddress, request body or signature',
  })
  @HttpCode(200)
  @Post('chains/:chainId/transactions/:safeAddress/propose')
  proposeTransaction(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Body(new ValidationPipe(ProposeTransactionDtoSchema))
    proposeTransactionDto: ProposeTransactionDto,
  ): Promise<TransactionDetails> {
    return this.transactionsService.proposeTransaction({
      chainId,
      safeAddress,
      proposeTransactionDto,
    });
  }

  @ApiOperation({
    summary: 'Get Safe creation transaction',
    description:
      'Retrieves the transaction that created the Safe, including the creation timestamp, creator address, factory used, and setup data.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe is deployed',
    example: '1',
  })
  @ApiParam({
    name: 'safeAddress',
    type: 'string',
    description: 'Safe contract address (0x prefixed hex string)',
  })
  @ApiOkResponse({
    type: CreationTransaction,
    description: 'Safe creation transaction details',
  })
  @ApiNotFoundResponse({
    description: 'Safe not found or creation transaction not available',
  })
  @HttpCode(200)
  @Get('chains/:chainId/safes/:safeAddress/transactions/creation')
  getCreationTransaction(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
  ): Promise<CreationTransaction> {
    return this.transactionsService.getCreationTransaction({
      chainId,
      safeAddress,
    });
  }
}
