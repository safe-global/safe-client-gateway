// SPDX-License-Identifier: FSL-1.1-MIT
import type { CounterfactualSafe } from '#/modules/counterfactual-safes/datasources/entities/counterfactual-safe.entity.db';

export type CounterfactualSafeCreation = Pick<
  CounterfactualSafe,
  | 'factoryAddress'
  | 'masterCopy'
  | 'saltNonce'
  | 'safeVersion'
  | 'threshold'
  | 'owners'
  | 'fallbackHandler'
  | 'setupTo'
  | 'setupData'
  | 'paymentToken'
  | 'payment'
  | 'paymentReceiver'
>;

export type CounterfactualSafeRegistration = CounterfactualSafeCreation &
  Pick<CounterfactualSafe, 'chainId' | 'address'>;
