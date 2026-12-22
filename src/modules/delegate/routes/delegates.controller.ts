// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address } from 'viem';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { DelegatesService } from '#/modules/delegate/routes/delegates.service';
import { CreateDelegateDto } from '#/modules/delegate/routes/entities/create-delegate.dto.entity';
import type { Delegate } from '#/modules/delegate/routes/entities/delegate.entity';
import { DelegatePage } from '#/modules/delegate/routes/entities/delegate.page.entity';
import { DeleteDelegateDto } from '#/modules/delegate/routes/entities/delete-delegate.dto.entity';
import { DeleteSafeDelegateDto } from '#/modules/delegate/routes/entities/delete-safe-delegate.dto.entity';
import type { GetDelegateDto } from '#/modules/delegate/routes/entities/get-delegate.dto.entity';
import { CreateDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/create-delegate.dto.schema';
import { DeleteDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/delete-delegate.dto.schema';
import { DeleteSafeDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/delete-safe-delegate.dto.schema';
import { GetDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/get-delegate.dto.schema';
import { RouteUrlDecorator } from '#/routes/common/decorators/route.url.decorator';
import type { Page } from '#/routes/common/entities/page.entity';
import type { PaginationData } from '#/routes/common/pagination/pagination.data';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { PaginationCursorSchema } from '#/validation/entities/schemas/pagination-cursor.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('delegates')
@Controller({
  version: '1',
})
export class DelegatesController {
  constructor(private readonly service: DelegatesService) {}

  @ApiOperation({
    deprecated: true,
    summary: 'Get delegates (deprecated)',
    description:
      'Retrieves a paginated list of delegates for a specific chain. This endpoint is deprecated, please use the v3 version instead.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where delegates are registered',
    example: '1',
  })
  @ApiQuery({
    name: 'safe',
    required: false,
    type: String,
    description: 'Filter by Safe address',
  })
  @ApiQuery({
    name: 'delegate',
    required: false,
    type: String,
    description: 'Filter by delegate address',
  })
  @ApiQuery({
    name: 'delegator',
    required: false,
    type: String,
    description: 'Filter by delegator address',
  })
  @ApiQuery({
    name: 'label',
    required: false,
    type: String,
    description: 'Filter by delegate label',
  })
  @ApiQuery({
    name: 'cursor',
    required: false,
    type: String,
    description: 'Pagination cursor for retrieving the next set of results',
  })
  @ApiOkResponse({
    type: DelegatePage,
    description: 'Paginated list of delegates retrieved successfully',
  })
  @ApiUnprocessableEntityResponse({ description: 'Invalid cursor' })
  @Get('chains/:chainId/delegates')
  getDelegates(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @RouteUrlDecorator() routeUrl: URL,
    @Query(new ValidationPipe(GetDelegateDtoSchema))
    getDelegateDto: GetDelegateDto,
    @Query('cursor', new ValidationPipe(PaginationCursorSchema))
    paginationData: PaginationData,
  ): Promise<Page<Delegate>> {
    return this.service.getDelegates({
      chainId,
      routeUrl,
      getDelegateDto,
      paginationData,
    });
  }

  @ApiOperation({
    deprecated: true,
    summary: 'Create delegate (deprecated)',
    description:
      'Creates a new delegate for a specific chain. This endpoint is deprecated, please use the v3 version instead.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the delegate will be registered',
    example: '1',
  })
  @ApiBody({
    type: CreateDelegateDto,
    description:
      'Delegate creation data including Safe address, delegate address, and signature',
  })
  @ApiNoContentResponse({
    description: 'Delegate created successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid delegate data or signature',
  })
  @ApiUnprocessableEntityResponse({
    description: 'The delegator is not an owner of the Safe',
  })
  @HttpCode(200)
  @Post('chains/:chainId/delegates')
  async postDelegate(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Body(new ValidationPipe(CreateDelegateDtoSchema))
    createDelegateDto: CreateDelegateDto,
  ): Promise<void> {
    await this.service.postDelegate({ chainId, createDelegateDto });
  }

  @ApiOperation({
    deprecated: true,
    summary: 'Delete delegate (deprecated)',
    description:
      'Deletes a delegate for a specific chain and address. This endpoint is deprecated, please use the v3 version instead.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the delegate is registered',
    example: '1',
  })
  @ApiParam({
    name: 'delegateAddress',
    type: 'string',
    description: 'Delegate address to delete (0x prefixed hex string)',
  })
  @ApiBody({
    type: DeleteDelegateDto,
    description: 'Signature proving authorization to delete the delegate',
  })
  @ApiNoContentResponse({
    description: 'Delegate deleted successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid signature or unauthorized deletion attempt',
  })
  @Delete('chains/:chainId/delegates/:delegateAddress')
  deleteDelegate(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('delegateAddress', new ValidationPipe(AddressSchema))
    delegateAddress: Address,
    @Body(new ValidationPipe(DeleteDelegateDtoSchema))
    deleteDelegateDto: DeleteDelegateDto,
  ): Promise<unknown> {
    return this.service.deleteDelegate({
      chainId,
      delegateAddress,
      deleteDelegateDto,
    });
  }

  @ApiOperation({
    deprecated: true,
    summary: 'Delete Safe delegate (deprecated)',
    description:
      'Removes a delegate from a specific Safe. This endpoint is deprecated, please use the v3 version instead.',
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
  @ApiParam({
    name: 'delegateAddress',
    type: 'string',
    description: 'Delegate address to remove (0x prefixed hex string)',
  })
  @ApiBody({
    type: DeleteSafeDelegateDto,
    description: 'Signature proving authorization to remove the delegate',
  })
  @ApiNoContentResponse({
    description: 'Safe delegate removed successfully',
  })
  @ApiBadRequestResponse({
    description: 'Invalid signature or unauthorized removal attempt',
  })
  @Delete('chains/:chainId/safes/:safeAddress/delegates/:delegateAddress')
  deleteSafeDelegate(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Body(new ValidationPipe(DeleteSafeDelegateDtoSchema))
    deleteSafeDelegateRequest: DeleteSafeDelegateDto,
  ): Promise<unknown> {
    return this.service.deleteSafeDelegate({
      chainId,
      deleteSafeDelegateRequest,
    });
  }
}
