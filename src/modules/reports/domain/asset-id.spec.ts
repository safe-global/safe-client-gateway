// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { getAssetId } from '#/modules/reports/domain/asset-id';

describe('getAssetId', () => {
  const chainId = faker.string.numeric({ length: { min: 1, max: 6 } });
  const tokenAddress = getAddress(faker.finance.ethereumAddress());

  it('is the fungible ID when Zerion valued the holding', () => {
    const fungibleId = faker.finance.ethereumAddress().toLowerCase();

    expect(getAssetId({ chainId, tokenAddress, fungibleId })).toBe(fungibleId);
  });

  it('is the token on its own network without a fungible ID', () => {
    expect(getAssetId({ chainId, tokenAddress, fungibleId: null })).toBe(
      `${chainId}:${tokenAddress.toLowerCase()}`,
    );
  });

  it('is the native token of the network without a fungible ID', () => {
    expect(getAssetId({ chainId, tokenAddress: null, fungibleId: null })).toBe(
      `${chainId}:native`,
    );
  });
});
