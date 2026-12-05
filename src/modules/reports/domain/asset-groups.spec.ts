// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { ZodError } from 'zod';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { AssetGroups } from '#/modules/reports/domain/asset-groups';

describe('AssetGroups', () => {
  const [chainId, otherChainId, unlistedChainId] = faker.helpers.uniqueArray(
    () => faker.string.numeric({ length: { min: 1, max: 6 } }),
    3,
  );
  const assetId = faker.finance.currencyCode();
  const address = getAddress(faker.finance.ethereumAddress());
  const otherAddress = getAddress(faker.finance.ethereumAddress());

  function createAssetGroups(bridgedAssets: unknown): AssetGroups {
    const config = new FakeConfigurationService();
    config.set('reports.bridgedAssets', bridgedAssets);
    return new AssetGroups(config);
  }

  const assetGroups = createAssetGroups({
    [chainId]: { [assetId]: address.toLowerCase() },
    [otherChainId]: { [assetId]: otherAddress },
  });

  it('maps a bridged token on each configured network to one asset', () => {
    expect(
      assetGroups.getAssetId({
        chainId,
        tokenAddress: address,
        symbol: assetId,
      }),
    ).toBe(assetId);
    expect(
      assetGroups.getAssetId({
        chainId: otherChainId,
        tokenAddress: otherAddress,
        symbol: assetId,
      }),
    ).toBe(assetId);
  });

  it('keeps a token at another address on its own network, whatever its symbol', () => {
    const tokenAddress = getAddress(faker.finance.ethereumAddress());

    expect(
      assetGroups.getAssetId({ chainId, tokenAddress, symbol: assetId }),
    ).toBe(`${chainId}:${tokenAddress}`);
  });

  it('keeps a known token on a network it is not listed for apart', () => {
    expect(
      assetGroups.getAssetId({
        chainId: unlistedChainId,
        tokenAddress: address,
        symbol: assetId,
      }),
    ).toBe(`${unlistedChainId}:${address}`);
  });

  it('groups native ETH across networks', () => {
    expect(
      assetGroups.getAssetId({ chainId, tokenAddress: null, symbol: 'ETH' }),
    ).toBe('ETH');
    expect(
      assetGroups.getAssetId({
        chainId: otherChainId,
        tokenAddress: null,
        symbol: 'ETH',
      }),
    ).toBe('ETH');
  });

  it('keeps another native token on its own network', () => {
    expect(
      assetGroups.getAssetId({
        chainId,
        tokenAddress: null,
        symbol: faker.string.alpha({ length: 4, casing: 'upper' }),
      }),
    ).toBe(`${chainId}:native`);
  });

  it('rejects a configured address that is not an address', () => {
    expect(() =>
      createAssetGroups({ [chainId]: { [assetId]: faker.lorem.word() } }),
    ).toThrow(ZodError);
  });
});
