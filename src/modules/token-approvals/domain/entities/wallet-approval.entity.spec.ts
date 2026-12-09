// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { walletApprovalBuilder } from '#/modules/token-approvals/domain/entities/__tests__/wallet-approval.builder';
import { WalletApprovalSchema } from '#/modules/token-approvals/domain/entities/wallet-approval.entity';

describe('WalletApprovalSchema', () => {
  it('should keep an HTTPS token logo', () => {
    const logo = faker.internet.url({ protocol: 'https' });
    const approval = walletApprovalBuilder().build();

    const result = WalletApprovalSchema.parse({
      ...approval,
      token: { ...approval.token, logo },
    });

    expect(result.token.logo).toBe(logo);
  });

  it.each([
    ['not a URL', faker.lorem.word()],
    ['an HTTP URL', faker.internet.url({ protocol: 'http' })],
    ['a script URL', `javascript:${faker.lorem.word()}()`],
    ['missing', undefined],
  ])(
    'should drop a token logo that is %s without failing the approval',
    (_, logo) => {
      const approval = walletApprovalBuilder().build();

      const result = WalletApprovalSchema.parse({
        ...approval,
        token: { ...approval.token, logo },
      });

      expect(result.token.logo).toBeNull();
      expect(result.token.address).toBe(approval.token.address);
    },
  );

  it.each([
    ['not a URL', faker.lorem.word()],
    ['an HTTP URL', faker.internet.url({ protocol: 'http' })],
    ['missing', undefined],
  ])(
    'should drop a spender entity logo that is %s without failing the approval',
    (_, entity_logo) => {
      const approval = walletApprovalBuilder().build();

      const result = WalletApprovalSchema.parse({
        ...approval,
        spender: { ...approval.spender, entity_logo },
      });

      expect(result.spender.entity_logo).toBeNull();
      expect(result.spender.entity).toBe(approval.spender.entity);
    },
  );

  it('should keep a spender that has only an address', () => {
    const approval = walletApprovalBuilder().build();

    const result = WalletApprovalSchema.parse({
      ...approval,
      spender: { address: approval.spender.address },
    });

    expect(result.spender).toEqual({
      address: approval.spender.address,
      address_label: null,
      entity: null,
      entity_logo: null,
    });
  });
});
