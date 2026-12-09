// SPDX-License-Identifier: FSL-1.1-MIT
import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { Address } from 'viem';
import { ChainIdSchema } from '#/modules/chains/domain/entities/schemas/chain-id.schema';
import { TokenApprovals } from '#/modules/token-approvals/routes/entities/token-approvals.dto.entity';
import { TokenApprovalsRateLimitGuard } from '#/modules/token-approvals/routes/guards/token-approvals-rate-limit.guard';
import { TokenApprovalsService } from '#/modules/token-approvals/routes/token-approvals.service';
import { CaptchaGuard } from '#/routes/captcha/guards/captcha.guard';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

@ApiTags('token-approvals')
@Controller({ path: '', version: '1' })
export class TokenApprovalsController {
  constructor(private readonly tokenApprovalsService: TokenApprovalsService) {}

  @ApiOperation({
    summary: 'List the open ERC-20 approvals of a Safe',
    description:
      'Open ERC-20 approvals of a Safe; each allowance is re-read on-chain and rows with a zero allowance are left out.',
  })
  @ApiOkResponse({ type: TokenApprovals })
  @ApiBadRequestResponse({ description: 'Chain not supported' })
  @ApiNotFoundResponse({ description: 'Safe not found on this chain' })
  @ApiUnprocessableEntityResponse({
    description: 'Invalid chain ID or Safe address',
  })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid CAPTCHA token' })
  @ApiTooManyRequestsResponse({ description: 'Rate limit reached' })
  @ApiServiceUnavailableResponse({
    description: 'Token approvals provider unavailable',
  })
  @UseGuards(TokenApprovalsRateLimitGuard, CaptchaGuard)
  @Get('chains/:chainId/safes/:safeAddress/token-approvals')
  getTokenApprovals(
    @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
    @Param('safeAddress', new ValidationPipe(AddressSchema))
    safeAddress: Address,
  ): Promise<TokenApprovals> {
    return this.tokenApprovalsService.getTokenApprovals({
      chainId,
      safeAddress,
    });
  }
}
