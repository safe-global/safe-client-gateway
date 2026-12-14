// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress, type Hex } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import { safePolicyGuardConfigurationBuilder } from '#/modules/policies/domain/entities/__tests__/safe-policy-guard-configuration.builder';
import {
  type ConfigurationRequest,
  ConfigurationRequestKind,
  ConfigurationRequestStatus,
  type LinkedTransaction,
} from '#/modules/policies/domain/entities/configuration-request.entity';

function hash(): Hex {
  return faker.string.hexadecimal({ length: 64, casing: 'lower' }) as Hex;
}

/** A Safe transaction linked to a request, queued at the Safe's next nonce. */
export function linkedTransactionBuilder(): IBuilder<LinkedTransaction> {
  const confirmationsRequired = faker.number.int({ min: 1, max: 5 });

  return new Builder<LinkedTransaction>()
    .with('safeTxHash', hash())
    .with('transactionHash', null)
    .with('nonce', faker.number.int({ min: 0, max: 1_000 }))
    .with(
      'confirmations',
      faker.number.int({ min: 0, max: confirmationsRequired }),
    )
    .with('confirmationsRequired', confirmationsRequired)
    .with('isExecuted', false)
    .with('canRunNow', true)
    .with('executedAt', null);
}

/** A queued configuration request, as the requests route returns it. */
export function configurationRequestBuilder(): IBuilder<ConfigurationRequest> {
  const configuration = safePolicyGuardConfigurationBuilder().build();
  const request = linkedTransactionBuilder().build();

  return new Builder<ConfigurationRequest>()
    .with('safe', {
      chainId: configuration.chainId,
      address: configuration.safeAddress,
    })
    .with('safeTxHash', request.safeTxHash as Hex)
    .with('kind', ConfigurationRequestKind.Request)
    .with('guard', getAddress(faker.finance.ethereumAddress()))
    .with('isGuardEnabled', true)
    .with('root', configuration.root)
    .with('configurations', configuration.configurations)
    .with('status', ConfigurationRequestStatus.Queued)
    .with('requestedAt', null)
    .with('readyAt', null)
    .with('expiresAt', null)
    .with('createdAt', Math.floor(configuration.createdAt.getTime() / 1_000))
    .with('transactions', { request, apply: [], cancel: [] });
}
