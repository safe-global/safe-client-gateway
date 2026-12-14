// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import {
  getFallbackHandlerDeployments,
  getProxyFactoryDeployments,
  getSafeL2SingletonDeployments,
} from '#/domain/common/utils/deployments';
import { predictCounterfactualSafeAddress } from '#/modules/counterfactual-safes/domain/helpers/counterfactual-safe-address.helper';
import type { CreateCounterfactualSafeDto } from '#/modules/counterfactual-safes/routes/entities/create-counterfactual-safe.dto.entity';

// Ethereum lists only the canonical deployment of each 1.4.1 contract
const DEPLOYMENT = { chainId: '1', version: '1.4.1' };

/**
 * Builds the creation parameters of a Safe on the official 1.4.1 contracts of Ethereum,
 * with the address the proxy factory deploys them to.
 */
export function createCounterfactualSafeDtoBuilder(): IBuilder<CreateCounterfactualSafeDto> {
  const owners = Array.from(
    { length: faker.number.int({ min: 1, max: 5 }) },
    () => getAddress(faker.finance.ethereumAddress()),
  );
  const creation = {
    factoryAddress: getProxyFactoryDeployments(DEPLOYMENT)[0],
    masterCopy: getSafeL2SingletonDeployments(DEPLOYMENT)[0],
    saltNonce: faker.string.numeric({ length: 13, allowLeadingZeros: false }),
    safeVersion: DEPLOYMENT.version,
    threshold: faker.number.int({ min: 1, max: owners.length }),
    owners,
    fallbackHandler: getFallbackHandlerDeployments(DEPLOYMENT)[0],
    setupTo: null,
    setupData: '0x' as const,
    paymentToken: null,
    payment: null,
    paymentReceiver: getAddress(faker.finance.ethereumAddress()),
  };
  const address = predictCounterfactualSafeAddress(creation);
  if (!address) {
    throw new Error('Creation parameters do not use official deployments');
  }

  return new Builder<CreateCounterfactualSafeDto>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('address', address)
    .with('factoryAddress', creation.factoryAddress)
    .with('masterCopy', creation.masterCopy)
    .with('saltNonce', creation.saltNonce)
    .with('safeVersion', creation.safeVersion)
    .with('threshold', creation.threshold)
    .with('owners', creation.owners)
    .with('fallbackHandler', creation.fallbackHandler)
    .with('to', creation.setupTo)
    .with('data', creation.setupData)
    .with('paymentToken', creation.paymentToken)
    .with('payment', creation.payment)
    .with('paymentReceiver', creation.paymentReceiver);
}
