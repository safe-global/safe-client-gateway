// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { getChainAddressKey } from '#/domain/common/utils/chain-address-key';

describe('getChainAddressKey', () => {
  it('keys an address by chain and address', () => {
    const chainId = faker.string.numeric();
    const address = getAddress(faker.finance.ethereumAddress());

    expect(getChainAddressKey({ chainId, address })).toBe(
      `${chainId}:${address}`,
    );
  });

  it('gives the same address on another chain another key', () => {
    const chainId = faker.string.numeric();
    const address = getAddress(faker.finance.ethereumAddress());

    expect(getChainAddressKey({ chainId: `${chainId}0`, address })).not.toBe(
      getChainAddressKey({ chainId, address }),
    );
  });
});
