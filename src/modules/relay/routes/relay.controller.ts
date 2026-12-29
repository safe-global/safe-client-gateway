// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseFilters,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnprocessableEntityResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import type { Address, Hex } from 'viem';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { RelayCalldataExceptionFilters } from '#/modules/relay/domain/exception-filters/relay-calldata.exception-filters';
import { RelayLimitReachedExceptionFilter } from '#/modules/relay/domain/exception-filters/relay-limit-reached.exception-filter';
import { RelayerNotAvailableExceptionFilter } from '#/modules/relay/domain/exception-filters/relayer-not-available.exception-filter';
import { SafeTxHashMismatchExceptionFilter } from '#/modules/relay/domain/exception-filters/safe-tx-hash-mismatch.exception-filter';
import { GasPaymentOptionUnavailableResponse } from '#/modules/relay/routes/entities/gas-payment-option-unavailable-response.entity';
import { RelayDto } from '#/modules/relay/routes/entities/relay.dto.entity';
import { Relay } from '#/modules/relay/routes/entities/relay.entity';
import { RelayAlreadyInProgressResponse } from '#/modules/relay/routes/entities/relay-already-in-progress-response.entity';
import { RelayErrorResponse } from '#/modules/relay/routes/entities/relay-error-response.entity';
import { RelayTaskStatus } from '#/modules/relay/routes/entities/relay-task-status.entity';
import { RelaysRemaining } from '#/modules/relay/routes/entities/relays-remaining.entity';
import { RelayDtoSchema } from '#/modules/relay/routes/entities/schemas/relay.dto.schema';
import { RelayService } from '#/modules/relay/routes/relay.service';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { BooleanStringSchema } from '#/validation/entities/schemas/boolean-string.schema';
import { HexSchema } from '#/validation/entities/schemas/hex.schema';
import { OpaqueIdSchema } from '#/validation/entities/schemas/opaque-id.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('relay')
@Controller({
  version: '1',
  path: 'chains/:chainId/relay',
})
export class RelayController {
  constructor(private readonly relayService: RelayService) {}

  @ApiOperation({
    summary: 'Relay transaction',
    description:
      'Relays a Safe transaction or Safe creation transaction using the relay service, which pays for gas fees. ' +
      'Supports execTransaction (Safe tx) and createProxyWithNonce (Safe creation) calldata. ' +
      'On relay-fee chains, safeTxHash is required and must match the hash derived on-chain from the submitted calldata. ' +
      'A free relay of a call on an existing Safe is checked on-chain first, and returns SIMULATION_FAILED if it would revert, for example without valid owner signatures. ' +
      'In the no-fee campaign, the gas the chain estimates for the transaction must also be within the campaign maximum. ' +
      'On chains where pre-relay Tenderly simulation is enabled, an execTransaction is simulated before being submitted: ' +
      'a confirmed revert returns SIMULATION_FAILED, and an unreachable simulator returns INDETERMINATE_SIMULATION ' +
      '(retry with acceptUnverifiedSimulation=true to proceed anyway when the simulator is unreachable).',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the Safe transaction will be executed',
    example: '1',
  })
  @ApiBody({
    type: RelayDto,
    description:
      'Transaction data to relay. safeTxHash is required on relay-fee chains and must correspond to the to + data fields. ' +
      'Set acceptUnverifiedSimulation=true to retry a relay skipping the simulation which previously returned INDETERMINATE_SIMULATION.',
  })
  @ApiOkResponse({
    type: Relay,
    description: 'Transaction relayed successfully',
  })
  @ApiBadRequestResponse({
    description: 'Request body failed schema validation',
  })
  @ApiForbiddenResponse({
    description:
      'Relay denied: safeTxHash missing, fee service rejected, or unofficial proxy factory',
  })
  @ApiExtraModels(
    GasPaymentOptionUnavailableResponse,
    RelayAlreadyInProgressResponse,
  )
  @ApiConflictResponse({
    description:
      'GAS_PAYMENT_OPTION_UNAVAILABLE: a transaction that refunds gas (`gasPrice` > 0) needs PAY_FROM_SAFE, which the chain does not offer. ' +
      'RELAY_ALREADY_IN_PROGRESS: a free relay for the current nonce of the Safe, or a recovery of it, was submitted in the last minutes.',
    schema: {
      oneOf: [
        { $ref: getSchemaPath(GasPaymentOptionUnavailableResponse) },
        { $ref: getSchemaPath(RelayAlreadyInProgressResponse) },
      ],
    },
  })
  @ApiUnprocessableEntityResponse({
    type: RelayErrorResponse,
    description:
      'Relay rejected. The consumers MUST branch on the `code` field; `message` is informational. ' +
      'Possible cases: safeTxHash does not match the transaction data, unrecognised transaction type, MAX_GAS_LIMIT_EXCEEDED (gas above the no-fee campaign maximum), ' +
      'SIMULATION_FAILED (the transaction would revert), or INDETERMINATE_SIMULATION (simulator unreachable; ' +
      'retry with `acceptUnverifiedSimulation=true` to proceed anyway).',
    schema: {
      examples: {
        simulationFailed: {
          summary: 'SIMULATION_FAILED',
          value: {
            code: 'SIMULATION_FAILED',
            message:
              "Relay denied: transaction simulation failed: Reverted with reason string: 'GS013'",
            statusCode: 422,
          },
        },
        indeterminateSimulation: {
          summary: 'INDETERMINATE_SIMULATION',
          value: {
            code: 'INDETERMINATE_SIMULATION',
            message: 'Relay simulation could not be completed.',
            statusCode: 422,
          },
        },
        safeTxHashMismatch: {
          summary: 'safeTxHash mismatch (no `code`)',
          value: {
            message:
              'Safe transaction hash mismatch: provided hash 0x... does not match the transaction data',
            statusCode: 422,
          },
        },
        maxGasLimitExceeded: {
          summary: 'MAX_GAS_LIMIT_EXCEEDED',
          value: {
            code: 'MAX_GAS_LIMIT_EXCEEDED',
            message:
              'Transaction exceeds maxGasLimit for transaction | current: 1200000 | limit: 1000000',
            statusCode: 422,
          },
        },
      },
    },
  })
  @ApiServiceUnavailableResponse({
    description: 'The transaction could not be checked on-chain',
  })
  @ApiTooManyRequestsResponse({
    description: 'Relay limit reached for this Safe',
  })
  @Post()
  @RelayCalldataExceptionFilters()
  @UseFilters(
    RelayLimitReachedExceptionFilter,
    SafeTxHashMismatchExceptionFilter,
  )
  async relay(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Body(new ValidationPipe(RelayDtoSchema))
    relayDto: RelayDto,
  ): Promise<Relay> {
    return await this.relayService.relay({ chainId, relayDto });
  }

  @ApiOperation({
    summary: 'Get relay task status',
    description:
      'Retrieves the status of a relay task from the relay provider. This is a proxy endpoint to securely query task status without exposing the API key.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID associated with the relay task',
    example: '11155111',
  })
  @ApiParam({
    name: 'taskId',
    type: 'string',
    description: 'Task ID returned from the relay transaction',
  })
  @ApiOkResponse({
    type: RelayTaskStatus,
    description: 'Task status retrieved successfully',
  })
  @ApiNotFoundResponse({
    description: 'Task not found',
  })
  @Get('status/:taskId')
  async getTaskStatus(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('taskId', new ValidationPipe(OpaqueIdSchema)) taskId: string,
  ): Promise<RelayTaskStatus> {
    return await this.relayService.getTaskStatus({ chainId, taskId });
  }

  @ApiOperation({
    summary: 'Get remaining relays',
    description:
      'Retrieves the free relays left for a specific Safe on the given chain: ' +
      'the no-fee campaign quota where the chain lists NO_FEE_CAMPAIGN, otherwise the daily limit where it lists FREE_DAILY_LIMIT. ' +
      'Safe creations are counted separately, against each owner of the new Safe.',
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
    description:
      'Address of the Safe, or of an owner of a Safe to create (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'safeTxHash',
    required: false,
    description:
      'Safe transaction hash (0x prefixed hex string). Ignored; kept so existing clients do not break.',
  })
  @ApiQuery({
    name: 'creation',
    required: false,
    type: Boolean,
    description:
      'Set to true for the free Safe creations left for an owner. ' +
      'By default a Safe gets its transactions, and any other address its creations.',
  })
  @ApiOkResponse({
    type: RelaysRemaining,
    description: 'Remaining relay quota retrieved successfully',
  })
  @ApiForbiddenResponse({
    description:
      'The chain has no relayer or lists no free option, such as a chain that only lists PAY_FROM_SAFE',
  })
  @Get(':safeAddress')
  @UseFilters(RelayerNotAvailableExceptionFilter)
  async getRelaysRemaining(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
    @Query('safeTxHash', new ValidationPipe(HexSchema.optional()))
    safeTxHash?: Hex,
    @Query('creation', new ValidationPipe(BooleanStringSchema.optional()))
    isCreation?: boolean,
  ): Promise<RelaysRemaining> {
    return await this.relayService.getRelaysRemaining({
      chainId,
      safeAddress,
      safeTxHash,
      isCreation,
    });
  }
}
