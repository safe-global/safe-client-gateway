// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { isAddressEqual } from 'viem';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type { CounterfactualSafeRegistration } from '#/modules/counterfactual-safes/domain/entities/counterfactual-safe-registration.entity';
import { predictCounterfactualSafeAddress } from '#/modules/counterfactual-safes/domain/helpers/counterfactual-safe-address.helper';
import type { CreateCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/create-counterfactual-safe.dto.entity';

export function toCounterfactualSafeRegistration(
  item: CreateCounterfactualSafeDto,
): CounterfactualSafeRegistration {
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

/**
 * Rejects the registrations whose address is not the one the official proxy
 * factory deploys their creation parameters to.
 */
export function assertAddressesMatchCreationParameters(
  safes: Array<CounterfactualSafeRegistration>,
): void {
  for (const safe of safes) {
    const predictedAddress = predictCounterfactualSafeAddress(safe);
    if (!predictedAddress) {
      throw new HttpExceptionNoLog(
        `Safe ${safe.address} on chain ${safe.chainId} is not created with official Safe ${safe.safeVersion} contracts of a supported version (1.3.0 or later).`,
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
