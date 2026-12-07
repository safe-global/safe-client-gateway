// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type { TokenAllowance } from '#/modules/token-approvals/domain/entities/token-allowance.entity';

export function tokenAllowanceBuilder(): IBuilder<TokenAllowance> {
  return new Builder<TokenAllowance>()
    .with('token', getAddress(faker.finance.ethereumAddress()))
    .with('spender', getAddress(faker.finance.ethereumAddress()))
    .with('allowance', faker.number.bigInt({ min: 1n }))
    .with('decimals', faker.number.int({ min: 0, max: 18 }));
}
