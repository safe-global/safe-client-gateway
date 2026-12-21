// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import { isDelegatedByOwner } from '#/modules/delegate/domain/utils/delegate.utils';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

@Injectable()
export class DelegatorVerifierHelper {
  constructor(
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
  ) {}

  /** A registration that names no Safe covers every Safe of its delegator. */
  async assertDelegatorOwnsSafe(args: {
    chainId: string;
    safeAddress: Address | null;
    delegator: Address;
  }): Promise<void> {
    if (!args.safeAddress) {
      return;
    }

    const { owners } = await this.safeRepository.getSafe({
      chainId: args.chainId,
      address: args.safeAddress,
    });

    if (!isDelegatedByOwner({ delegator: args.delegator }, owners)) {
      throw new HttpExceptionNoLog(
        'The delegator is not an owner of the Safe',
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }
}
