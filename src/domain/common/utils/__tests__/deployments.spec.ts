// SPDX-License-Identifier: FSL-1.1-MIT

import { getAddress } from 'viem';
import {
  getAllMultiSendDeployments,
  getAllowanceModuleAbi,
  getAllowanceModuleDeployments,
  getExtensibleFallbackHandlerVersions,
  getFallbackHandlerVersionDeployments,
  getFallbackHandlerVersions,
  getMultiSendCallOnlyDeployments,
  getMultiSendDeployments,
  getProxyFactoryDeployments,
  getProxyFactoryVersionDeployments,
  getSafeL2SingletonVersionDeployments,
  getSafeL2SingletonVersions,
  getSafeMigrationVersions,
  getSafeSingletonVersionDeployments,
  getSafeSingletonVersions,
  getSafeToL2SetupVersionDeployments,
  getSafeToL2SetupVersions,
  getTokenCallbackHandlerVersions,
  isExtensibleFallbackHandlerDeployed,
  isFallbackHandlerDeployed,
  isTokenCallbackHandlerDeployed,
} from '#/domain/common/utils/deployments';

// Canonical 1.5.0 deployment addresses (identical across all chains)
const EXTENSIBLE_FALLBACK_HANDLER_150 = getAddress(
  '0x85a8ca358D388530ad0fB95D0cb89Dd44Fc242c3',
);
const COMPATIBILITY_FALLBACK_HANDLER_150 = getAddress(
  '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
);
const TOKEN_CALLBACK_HANDLER_150 = getAddress(
  '0x54e86d004d71a8D2112ec75FaCE57D730b0433F3',
);
const MAINNET_CHAIN_ID = '1';

describe('deployments', () => {
  describe('getFallbackHandlerVersions', () => {
    it('should include all CompatibilityFallbackHandler versions', () => {
      expect(getFallbackHandlerVersions()).toEqual(
        expect.arrayContaining(['1.3.0', '1.4.1', '1.5.0']),
      );
    });
  });

  describe('getExtensibleFallbackHandlerVersions', () => {
    it('should include 1.5.0, the version the ExtensibleFallbackHandler was introduced in', () => {
      expect(getExtensibleFallbackHandlerVersions()).toEqual(
        expect.arrayContaining(['1.5.0']),
      );
    });
  });

  describe('getTokenCallbackHandlerVersions', () => {
    it('should list only 1.5.0, leaving out the 1.1.1 DefaultCallbackHandler', () => {
      expect(getTokenCallbackHandlerVersions()).toEqual(['1.5.0']);
    });
  });

  describe('isTokenCallbackHandlerDeployed', () => {
    it('should return true for the canonical TokenCallbackHandler deployment', () => {
      expect(
        isTokenCallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.5.0',
          address: TOKEN_CALLBACK_HANDLER_150,
        }),
      ).toBe(true);
    });

    it('should return false for the CompatibilityFallbackHandler deployment', () => {
      expect(
        isTokenCallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.5.0',
          address: COMPATIBILITY_FALLBACK_HANDLER_150,
        }),
      ).toBe(false);
    });
  });

  describe('getSafeToL2SetupVersions', () => {
    it('should include all SafeToL2Setup versions', () => {
      expect(getSafeToL2SetupVersions()).toEqual(
        expect.arrayContaining(['1.4.1', '1.5.0']),
      );
    });
  });

  describe('getSafeSingletonVersions', () => {
    it('should include all L1 singleton versions', () => {
      expect(getSafeSingletonVersions()).toEqual(
        expect.arrayContaining(['1.3.0', '1.4.1', '1.5.0']),
      );
    });
  });

  describe('getSafeL2SingletonVersions', () => {
    it('should include all L2 singleton versions', () => {
      expect(getSafeL2SingletonVersions()).toEqual(
        expect.arrayContaining(['1.3.0', '1.4.1', '1.5.0']),
      );
    });
  });

  describe('getSafeMigrationVersions', () => {
    it('should include all SafeMigration versions', () => {
      expect(getSafeMigrationVersions()).toEqual(
        expect.arrayContaining(['1.4.1', '1.5.0']),
      );
    });
  });

  describe('isExtensibleFallbackHandlerDeployed', () => {
    it('should return true for the canonical ExtensibleFallbackHandler deployment', () => {
      expect(
        isExtensibleFallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.5.0',
          address: EXTENSIBLE_FALLBACK_HANDLER_150,
        }),
      ).toBe(true);
    });

    it('should return false for the CompatibilityFallbackHandler deployment', () => {
      expect(
        isExtensibleFallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.5.0',
          address: COMPATIBILITY_FALLBACK_HANDLER_150,
        }),
      ).toBe(false);
    });

    it('should return false for versions preceding the ExtensibleFallbackHandler', () => {
      expect(
        isExtensibleFallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.4.1',
          address: EXTENSIBLE_FALLBACK_HANDLER_150,
        }),
      ).toBe(false);
    });
  });

  describe('isFallbackHandlerDeployed', () => {
    it('should not recognize the ExtensibleFallbackHandler as a CompatibilityFallbackHandler', () => {
      expect(
        isFallbackHandlerDeployed({
          chainId: MAINNET_CHAIN_ID,
          version: '1.5.0',
          address: EXTENSIBLE_FALLBACK_HANDLER_150,
        }),
      ).toBe(false);
    });
  });

  describe('getProxyFactoryVersionDeployments', () => {
    it('should return the addresses of the requested deployment types', () => {
      expect(
        getProxyFactoryVersionDeployments({
          version: '1.3.0',
          deploymentTypes: ['canonical', 'eip155', 'zksync'],
        }),
      ).toEqual([
        getAddress('0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2'),
        getAddress('0xC22834581EbC8527d974F8a1c97E1bEA4EF910BC'),
        getAddress('0xDAec33641865E4651fB43181C6DB6f7232Ee91c2'),
      ]);
      expect(
        getProxyFactoryVersionDeployments({
          version: '1.3.0',
          deploymentTypes: ['zksync'],
        }),
      ).toEqual([getAddress('0xDAec33641865E4651fB43181C6DB6f7232Ee91c2')]);
    });

    it('should include every address listed for a chain', () => {
      const SEPOLIA_CHAIN_ID = '11155111';

      for (const version of ['1.3.0', '1.4.1', '1.5.0']) {
        expect(
          getProxyFactoryVersionDeployments({
            version,
            deploymentTypes: ['canonical', 'eip155'],
          }),
        ).toEqual(
          expect.arrayContaining(
            getProxyFactoryDeployments({ chainId: SEPOLIA_CHAIN_ID, version }),
          ),
        );
      }
    });

    it('should skip deployment types the version does not have', () => {
      expect(
        getProxyFactoryVersionDeployments({
          version: '1.5.0',
          deploymentTypes: ['zksync'],
        }),
      ).toEqual([]);
    });

    it('should return nothing for an unknown version', () => {
      expect(
        getProxyFactoryVersionDeployments({
          version: '0.0.1',
          deploymentTypes: ['canonical'],
        }),
      ).toEqual([]);
    });
  });

  describe.each([
    {
      name: 'getSafeSingletonVersionDeployments',
      getVersionDeployments: getSafeSingletonVersionDeployments,
    },
    {
      name: 'getSafeL2SingletonVersionDeployments',
      getVersionDeployments: getSafeL2SingletonVersionDeployments,
    },
    {
      name: 'getFallbackHandlerVersionDeployments',
      getVersionDeployments: getFallbackHandlerVersionDeployments,
    },
    {
      name: 'getSafeToL2SetupVersionDeployments',
      getVersionDeployments: getSafeToL2SetupVersionDeployments,
    },
  ])('$name', ({ getVersionDeployments }) => {
    it('should return one address per deployment type of the version', () => {
      expect(
        getVersionDeployments({
          version: '1.4.1',
          deploymentTypes: ['canonical', 'zksync'],
        }),
      ).toHaveLength(2);
    });

    it('should return nothing for an unknown version', () => {
      expect(
        getVersionDeployments({
          version: '0.0.1',
          deploymentTypes: ['canonical'],
        }),
      ).toEqual([]);
    });
  });

  describe('getAllMultiSendDeployments', () => {
    it('should return the MultiSend and MultiSendCallOnly addresses of every version deployed on the chain', () => {
      const SEPOLIA_CHAIN_ID = '11155111';
      const all = getAllMultiSendDeployments({ chainId: SEPOLIA_CHAIN_ID });

      for (const version of ['1.3.0', '1.4.1', '1.5.0']) {
        expect(all).toEqual(
          expect.arrayContaining([
            ...getMultiSendDeployments({ chainId: SEPOLIA_CHAIN_ID, version }),
            ...getMultiSendCallOnlyDeployments({
              chainId: SEPOLIA_CHAIN_ID,
              version,
            }),
          ]),
        );
      }
    });

    it('should return nothing on a chain without a deployment', () => {
      expect(getAllMultiSendDeployments({ chainId: '4294967295' })).toEqual([]);
    });
  });

  describe('getAllowanceModuleDeployments', () => {
    it('should return the addresses of every published version deployed on the chain', () => {
      // Gnosis Chain has both v0.1.0 and v0.1.1 of the AllowanceModule.
      const GNOSIS_CHAIN_ID = '100';

      expect(
        getAllowanceModuleDeployments({ chainId: GNOSIS_CHAIN_ID }),
      ).toEqual(
        expect.arrayContaining([
          getAddress('0xAA46724893dedD72658219405185Fb0Fc91e091C'), // v0.1.1
          getAddress('0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134'), // v0.1.0
        ]),
      );
    });

    it('should return only the versions actually deployed on the chain', () => {
      const SEPOLIA_CHAIN_ID = '11155111';

      expect(
        getAllowanceModuleDeployments({ chainId: SEPOLIA_CHAIN_ID }),
      ).toEqual([getAddress('0xCFbFaC74C26F8647cBDb8c5caf80BB5b32E43134')]);
    });

    it('should return an empty array for a chain with no AllowanceModule deployment', () => {
      expect(getAllowanceModuleDeployments({ chainId: '999999999' })).toEqual(
        [],
      );
    });
  });

  describe('getAllowanceModuleAbi', () => {
    it('should include the functions the pending-policies decoder depends on', () => {
      const abi = getAllowanceModuleAbi();
      const functionNames = abi
        .filter((item) => item.type === 'function')
        .map((item) => item.name);

      expect(functionNames).toEqual(
        expect.arrayContaining([
          'addDelegate',
          'removeDelegate',
          'setAllowance',
          'resetAllowance',
          'deleteAllowance',
        ]),
      );
    });
  });
});
