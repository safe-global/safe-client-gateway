// SPDX-License-Identifier: FSL-1.1-MIT

import {
  ConflictException,
  HttpStatus,
  Inject,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { isAddressEqual } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { getAuthenticatedUserIdOrFail } from '#/modules/auth/utils/assert-authenticated.utils';
import { ICounterfactualSafesRepository } from '#/modules/counterfactual-safes/domain/counterfactual-safes.repository.interface';
import { predictCounterfactualSafeAddress } from '#/modules/counterfactual-safes/domain/helpers/counterfactual-safe-address.helper';
import { transformCounterfactualSafesResponse } from '#/modules/counterfactual-safes/routes/counterfactual-safes.utils';
import type { CreateCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/create-counterfactual-safe.dto.entity';
import type { DeleteCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/delete-counterfactual-safe.dto.entity';
import type { GetCounterfactualSafesResponse } from '#/modules/counterfactual-safes/routes/entities/get-counterfactual-safe.dto.entity';
import { ISafeRepository } from '#/modules/safe/domain/safe.repository.interface';

@Injectable()
export class CounterfactualSafesService {
  public constructor(
    @Inject(ICounterfactualSafesRepository)
    private readonly counterfactualSafesRepository: ICounterfactualSafesRepository,
    @Inject(ISafeRepository)
    private readonly safeRepository: ISafeRepository,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {}

  public async create(args: {
    authPayload: AuthPayload;
    payload: Array<CreateCounterfactualSafeDto>;
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);
    const safes = args.payload.map(toCounterfactualSafe);

    assertAddressesMatchCreationParameters(safes);
    await this.assertNoneDeployed(safes);

    return await this.counterfactualSafesRepository.create({
      creatorId: userId,
      payload: safes,
    });
  }

  public async get(
    authPayload: AuthPayload,
  ): Promise<GetCounterfactualSafesResponse> {
    const userId = getAuthenticatedUserIdOrFail(authPayload);

    const counterfactualSafes =
      await this.counterfactualSafesRepository.findByUserId({
        userId,
      });

    return {
      safes: transformCounterfactualSafesResponse(counterfactualSafes),
    };
  }

  public async delete(args: {
    authPayload: AuthPayload;
    payload: Array<DeleteCounterfactualSafeDto>;
  }): Promise<void> {
    const userId = getAuthenticatedUserIdOrFail(args.authPayload);

    await this.counterfactualSafesRepository.delete({
      userId,
      payload: args.payload,
    });
  }

  // Reject the whole request if any submitted Safe is already deployed —
  // counterfactual rows must only hold undeployed Safes.
  private async assertNoneDeployed(
    safes: Array<CounterfactualSafeToCreate>,
  ): Promise<void> {
    const deploymentChecks = await Promise.all(
      safes.map((safe) =>
        this.safeRepository
          .isSafe({ chainId: safe.chainId, address: safe.address })
          .catch((error: unknown) => {
            this.loggingService.warn({
              message: 'Failed to check Safe deployment',
              chainId: safe.chainId,
              address: safe.address,
              error: asError(error).message,
            });
            throw new ServiceUnavailableException(
              'Could not check whether the Safes are deployed. Try again later.',
            );
          }),
      ),
    );

    if (deploymentChecks.some(Boolean)) {
      throw new ConflictException(
        'One or more Safes are already deployed and cannot be saved as counterfactual.',
      );
    }
  }
}

type CounterfactualSafeToCreate = Parameters<
  ICounterfactualSafesRepository['create']
>[0]['payload'][number];

function toCounterfactualSafe(
  item: CreateCounterfactualSafeDto,
): CounterfactualSafeToCreate {
  return {
    chainId: item.chainId,
    address: item.address,
    factoryAddress: item.factoryAddress,
    masterCopy: item.masterCopy,
    saltNonce: item.saltNonce,
    safeVersion: item.safeVersion,
    threshold: item.threshold,
    owners: item.owners,
    fallbackHandler: item.fallbackHandler ?? null,
    setupTo: item.to ?? null,
    setupData: item.data,
    paymentToken: item.paymentToken ?? null,
    payment: item.payment ?? null,
    paymentReceiver: item.paymentReceiver ?? null,
  };
}

// The address must be the one the official proxy factory deploys these
// creation parameters to, so a registration always carries the Safe's real setup.
function assertAddressesMatchCreationParameters(
  safes: Array<CounterfactualSafeToCreate>,
): void {
  for (const safe of safes) {
    const predictedAddress = predictCounterfactualSafeAddress(safe);
    if (!predictedAddress) {
      throw new HttpExceptionNoLog(
        `Safe ${safe.address} on chain ${safe.chainId} is not created with official Safe ${safe.safeVersion} contracts.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
    if (!isAddressEqual(predictedAddress, safe.address)) {
      throw new HttpExceptionNoLog(
        `Safe ${safe.address} on chain ${safe.chainId} does not match its creation parameters.`,
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  }
}
