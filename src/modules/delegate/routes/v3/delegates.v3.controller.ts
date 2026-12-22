// SPDX-License-Identifier: FSL-1.1-MIT
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import { CreateDelegateDto } from '#/modules/delegate/routes/entities/create-delegate.dto.entity';
import type { Delegate } from '#/modules/delegate/routes/entities/delegate.entity';
import { DelegatePage } from '#/modules/delegate/routes/entities/delegate.page.entity';
import type { GetDelegateDto } from '#/modules/delegate/routes/entities/get-delegate.dto.entity';
import { CreateDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/create-delegate.dto.schema';
import { GetDelegateDtoSchema } from '#/modules/delegate/routes/entities/schemas/get-delegate.dto.schema';
import { DelegatesV3Service } from '#/modules/delegate/routes/v3/delegates.v3.service';
import { DeleteDelegateV3Dto } from '#/modules/delegate/routes/v3/entities/delete-delegate.v3.dto.entity';
import { DeleteDelegateV3DtoSchema } from '#/modules/delegate/routes/v3/entities/schemas/delete-delegate.v3.dto.schema';
import { UpdateDelegateV3DtoSchema } from '#/modules/delegate/routes/v3/entities/schemas/update-delegate.v3.dto.schema';
import { UpdateDelegateV3Dto } from '#/modules/delegate/routes/v3/entities/update-delegate.v3.dto.entity';
import { RouteUrlDecorator } from '#/routes/common/decorators/route.url.decorator';
import type { Page } from '#/routes/common/entities/page.entity';
import type { PaginationData } from '#/routes/common/pagination/pagination.data';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { PaginationCursorSchema } from '#/validation/entities/schemas/pagination-cursor.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('delegates')
@Controller({ version: '3' })
export class DelegatesV3Controller {
  constructor(private readonly service: DelegatesV3Service) {}

  @ApiOperation({
    summary: 'Get delegates',
    description:
      'Retrieves a paginated list of delegates for a specific chain with optional filtering by Safe, delegate, delegator, or label.',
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
    description: 'Filter by Safe address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'delegate',
    required: false,
    type: String,
    description: 'Filter by delegate address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'delegator',
    required: false,
    type: String,
    description: 'Filter by delegator address (0x prefixed hex string)',
  })
  @ApiQuery({
    name: 'label',
    required: false,
    type: String,
    description: 'Filter by delegate label or name',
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
    summary: 'Create delegate',
    description:
      'Creates a new delegate relationship between a Safe and a delegate address. Requires proper authorization signature.',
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
      'Delegate creation data including Safe address, delegate address, label, and authorization signature',
  })
  @ApiNoContentResponse({
    description: 'Delegate created successfully',
  })
  @ApiBadRequestResponse({
    description:
      'Invalid delegate data, signature, or unauthorized creation attempt',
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
    summary: 'Update delegate',
    description:
      'Updates an existing delegate relationship (e.g. the delegate label). Requires proper authorization signature.',
  })
  @ApiParam({
    name: 'chainId',
    type: 'string',
    description: 'Chain ID where the delegate is registered',
    example: '1',
  })
  @ApiBody({
    type: UpdateDelegateV3Dto,
    description:
      'Delegate update data including Safe address, delegate address, delegator, label, and authorization signature',
  })
  @ApiNoContentResponse({
    description: 'Delegate updated successfully',
  })
  @ApiBadRequestResponse({
    description:
      'Invalid delegate data, signature, or unauthorized update attempt',
  })
  @ApiUnprocessableEntityResponse({
    description: 'The delegator is not an owner of the Safe',
  })
  @HttpCode(200)
  @Patch('chains/:chainId/delegates')
  async updateDelegate(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Body(new ValidationPipe(UpdateDelegateV3DtoSchema))
    updateDelegateV3Dto: UpdateDelegateV3Dto,
  ): Promise<void> {
    await this.service.updateDelegate({ chainId, updateDelegateV3Dto });
  }

  @ApiOperation({
    summary: 'Delete delegate',
    description:
      'Removes a delegate relationship for a specific delegate address. Requires proper authorization signature.',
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
    description: 'Delegate address to remove (0x prefixed hex string)',
  })
  @ApiBody({
    type: DeleteDelegateV3Dto,
    description:
      'Signature and data proving authorization to delete the delegate',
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
    @Body(new ValidationPipe(DeleteDelegateV3DtoSchema))
    deleteDelegateV3Dto: DeleteDelegateV3Dto,
  ): Promise<void> {
    return this.service.deleteDelegate({
      chainId,
      delegateAddress,
      deleteDelegateV3Dto,
    });
  }
}
