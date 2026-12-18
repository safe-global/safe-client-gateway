// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';

describe('getChainAddressKey', () => {
  it('keys an address by chain and lower-case address', () => {
    const chainId = faker.string.numeric();
    const address = getAddress(faker.finance.ethereumAddress());

    expect(getChainAddressKey({ chainId, address })).toBe(
      `${chainId}:${address.toLowerCase()}`,
    );
  });

  it('gives a checksummed and a lower-case address the same key', () => {
    const chainId = faker.string.numeric();
    const address = getAddress(faker.finance.ethereumAddress());

    expect(getChainAddressKey({ chainId, address })).toBe(
      getChainAddressKey({ chainId, address: address.toLowerCase() }),
    );
  });

  it('gives the same address on another chain another key', () => {
    const address = getAddress(faker.finance.ethereumAddress());
    const [chainId, otherChainId] = faker.helpers.uniqueArray(
      () => faker.string.numeric({ length: 3 }),
      2,
    );

    expect(getChainAddressKey({ chainId, address })).not.toBe(
      getChainAddressKey({ chainId: otherChainId, address }),
    );
  });
});
