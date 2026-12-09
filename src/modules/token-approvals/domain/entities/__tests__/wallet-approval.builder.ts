// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import type {
  WalletApproval,
  WalletApprovalSpender,
  WalletApprovalsPage,
  WalletApprovalToken,
} from '#/modules/token-approvals/domain/entities/wallet-approval.entity';

export function walletApprovalTokenBuilder(): IBuilder<WalletApprovalToken> {
  return new Builder<WalletApprovalToken>()
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .with('name', faker.finance.currencyName())
    .with('symbol', faker.finance.currencyCode())
    .with('logo', faker.image.url())
    .with('possible_spam', faker.datatype.boolean());
}

export function walletApprovalSpenderBuilder(): IBuilder<WalletApprovalSpender> {
  return new Builder<WalletApprovalSpender>()
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .with('address_label', faker.company.name())
    .with('entity', faker.company.name())
    .with('entity_logo', faker.internet.url({ protocol: 'https' }));
}

export function walletApprovalBuilder(): IBuilder<WalletApproval> {
  return new Builder<WalletApproval>()
    .with('token', walletApprovalTokenBuilder().build())
    .with('spender', walletApprovalSpenderBuilder().build());
}

export function walletApprovalsPageBuilder(): IBuilder<WalletApprovalsPage> {
  return new Builder<WalletApprovalsPage>().with('cursor', null).with(
    'result',
    faker.helpers.multiple(() => walletApprovalBuilder().build(), {
      count: { min: 1, max: 5 },
    }),
  );
}
