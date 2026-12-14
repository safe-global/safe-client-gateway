// SPDX-License-Identifier: FSL-1.1-MIT
import {
  type Address,
  concat,
  encodeFunctionData,
  encodePacked,
  getAddress,
  getCreate2Address,
  type Hash,
  type Hex,
  isAddressEqual,
  keccak256,
  pad,
  parseAbi,
  slice,
  toHex,
  zeroAddress,
} from 'viem';
import {
  getFallbackHandlerVersionDeployments,
  getProxyFactoryVersionDeployments,
  getSafeL2SingletonVersionDeployments,
  getSafeSingletonVersionDeployments,
  getSafeToL2SetupVersionDeployments,
  getSafeToL2SetupVersions,
  getZkSyncProxyFactoryDeployment,
} from '#/domain/common/utils/deployments';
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

const SAFE_SETUP_ABI = parseAbi([
  'function setup(address[] _owners, uint256 _threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
]);

const SAFE_TO_L2_SETUP_ABI = parseAbi([
  'function setupToL2(address l2Singleton)',
]);

/**
 * `type(SafeProxy).creationCode` of the EVM proxy factory per Safe version,
 * taken from the released contract artifacts; the factory runtime they embed
 * in hashes to the `codeHash` safe-deployments lists for the factory.
 */
const SAFE_PROXY_CREATION_CODE: Readonly<Record<string, Hex>> = {
  '1.3.0':
    '0x608060405234801561001057600080fd5b506040516101e63803806101e68339818101604052602081101561003357600080fd5b8101908080519060200190929190505050600073ffffffffffffffffffffffffffffffffffffffff168173ffffffffffffffffffffffffffffffffffffffff1614156100ca576040517f08c379a00000000000000000000000000000000000000000000000000000000081526004018080602001828103825260228152602001806101c46022913960400191505060405180910390fd5b806000806101000a81548173ffffffffffffffffffffffffffffffffffffffff021916908373ffffffffffffffffffffffffffffffffffffffff1602179055505060ab806101196000396000f3fe608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea2646970667358221220d1429297349653a4918076d650332de1a1068c5f3e07c5c82360c277770b955264736f6c63430007060033496e76616c69642073696e676c65746f6e20616464726573732070726f7669646564',
  '1.4.1':
    '0x608060405234801561001057600080fd5b506040516101e63803806101e68339818101604052602081101561003357600080fd5b8101908080519060200190929190505050600073ffffffffffffffffffffffffffffffffffffffff168173ffffffffffffffffffffffffffffffffffffffff1614156100ca576040517f08c379a00000000000000000000000000000000000000000000000000000000081526004018080602001828103825260228152602001806101c46022913960400191505060405180910390fd5b806000806101000a81548173ffffffffffffffffffffffffffffffffffffffff021916908373ffffffffffffffffffffffffffffffffffffffff1602179055505060ab806101196000396000f3fe608060405273ffffffffffffffffffffffffffffffffffffffff600054167fa619486e0000000000000000000000000000000000000000000000000000000060003514156050578060005260206000f35b3660008037600080366000845af43d6000803e60008114156070573d6000fd5b3d6000f3fea264697066735822122003d1488ee65e08fa41e58e888a9865554c535f2c77126a82cb4c0f917f31441364736f6c63430007060033496e76616c69642073696e676c65746f6e20616464726573732070726f7669646564',
  '1.5.0':
    '0x608060405234801561001057600080fd5b506040516101b63803806101b68339818101604052602081101561003357600080fd5b8101908080519060200190929190505050600073ffffffffffffffffffffffffffffffffffffffff168173ffffffffffffffffffffffffffffffffffffffff1614156100ca576040517f08c379a00000000000000000000000000000000000000000000000000000000081526004018080602001828103825260228152602001806101946022913960400191505060405180910390fd5b806000806101000a81548173ffffffffffffffffffffffffffffffffffffffff021916908373ffffffffffffffffffffffffffffffffffffffff16021790555050607b806101196000396000f3fe608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033496e76616c69642073696e676c65746f6e20616464726573732070726f7669646564',
};

/**
 * EraVM bytecode hash of the SafeProxy deployed by the zksync-flavour proxy
 * factory, per Safe version. EraVM deployments end at 1.4.1.
 */
const ERA_VM_SAFE_PROXY_BYTECODE_HASH: Readonly<Record<string, Hash>> = {
  '1.3.0': '0x0100004124426fb9ebb25e27d670c068e52f9ba631bd383279a188be47e3f86d',
  '1.4.1': '0x0100003b6cfa15bd7d1cae1c9c022074524d7785d34859ad0576d8fab4305d4f',
};

const ZKSYNC_CREATE2_PREFIX = keccak256(toHex('zksyncCreate2'));

/**
 * Returns the address the official proxy factory deploys a Safe with the given
 * creation parameters to, or `null` if a contract in them (proxy factory,
 * singleton, fallback handler or setup call) is not an official deployment of
 * `safeVersion`.
 */
export function predictCounterfactualSafeAddress(
  creation: CounterfactualSafeCreation,
): Address | null {
  if (!usesOfficialDeployments(creation)) {
    return null;
  }

  const salt = keccak256(
    encodePacked(
      ['bytes32', 'uint256'],
      [keccak256(encodeSetupCall(creation)), BigInt(creation.saltNonce)],
    ),
  );

  const eraVmProxyBytecodeHash = getEraVmProxyBytecodeHash(creation);
  if (eraVmProxyBytecodeHash) {
    return getEraVmCreate2Address({
      factoryAddress: creation.factoryAddress,
      salt,
      bytecodeHash: eraVmProxyBytecodeHash,
      constructorInput: pad(creation.masterCopy),
    });
  }

  const proxyCreationCode = SAFE_PROXY_CREATION_CODE[creation.safeVersion];
  if (!proxyCreationCode) {
    return null;
  }

  return getCreate2Address({
    from: creation.factoryAddress,
    salt,
    bytecode: concat([proxyCreationCode, pad(creation.masterCopy)]),
  });
}

function usesOfficialDeployments(
  creation: CounterfactualSafeCreation,
): boolean {
  const version = { version: creation.safeVersion };
  return (
    isOneOf(
      creation.factoryAddress,
      getProxyFactoryVersionDeployments(version),
    ) &&
    isOneOf(creation.masterCopy, [
      ...getSafeSingletonVersionDeployments(version),
      ...getSafeL2SingletonVersionDeployments(version),
    ]) &&
    (isUnset(creation.fallbackHandler) ||
      isOneOf(
        creation.fallbackHandler,
        getFallbackHandlerVersionDeployments(version),
      )) &&
    isOfficialSetupCall(creation)
  );
}

/**
 * The setup call delegatecalls `to` with `data`, which could change the owners
 * after setup, so only the official SafeToL2Setup migration to an official L2
 * singleton is accepted.
 */
function isOfficialSetupCall(creation: CounterfactualSafeCreation): boolean {
  if (isUnset(creation.setupTo)) {
    return true;
  }

  const safeToL2Setups = getSafeToL2SetupVersions().flatMap((version) =>
    getSafeToL2SetupVersionDeployments({ version }),
  );
  const setupData = creation.setupData.toLowerCase();

  return (
    isOneOf(creation.setupTo, safeToL2Setups) &&
    getSafeL2SingletonVersionDeployments({
      version: creation.safeVersion,
    }).some(
      (l2Singleton) =>
        encodeFunctionData({
          abi: SAFE_TO_L2_SETUP_ABI,
          functionName: 'setupToL2',
          args: [l2Singleton],
        }) === setupData,
    )
  );
}

function encodeSetupCall(creation: CounterfactualSafeCreation): Hex {
  return encodeFunctionData({
    abi: SAFE_SETUP_ABI,
    functionName: 'setup',
    args: [
      creation.owners,
      BigInt(creation.threshold),
      creation.setupTo ?? zeroAddress,
      creation.setupData,
      creation.fallbackHandler ?? zeroAddress,
      creation.paymentToken ?? zeroAddress,
      BigInt(creation.payment ?? 0),
      creation.paymentReceiver ?? zeroAddress,
    ],
  });
}

/**
 * The factory flavour, not the chain, decides the formula: an EraVM factory
 * derives the proxy address with zkSync's own CREATE2 formula.
 */
function getEraVmProxyBytecodeHash(
  creation: CounterfactualSafeCreation,
): Hash | null {
  const eraVmFactory = getZkSyncProxyFactoryDeployment({
    version: creation.safeVersion,
  });
  const bytecodeHash = ERA_VM_SAFE_PROXY_BYTECODE_HASH[creation.safeVersion];

  if (
    !(
      eraVmFactory &&
      bytecodeHash &&
      isAddressEqual(eraVmFactory, creation.factoryAddress)
    )
  ) {
    return null;
  }
  return bytecodeHash;
}

function getEraVmCreate2Address(args: {
  factoryAddress: Address;
  salt: Hash;
  bytecodeHash: Hash;
  constructorInput: Hex;
}): Address {
  const hash = keccak256(
    concat([
      ZKSYNC_CREATE2_PREFIX,
      pad(args.factoryAddress),
      args.salt,
      args.bytecodeHash,
      keccak256(args.constructorInput),
    ]),
  );
  return getAddress(slice(hash, 12));
}

function isOneOf(address: Address | null, addresses: Array<Address>): boolean {
  return (
    address !== null &&
    addresses.some((official) => isAddressEqual(official, address))
  );
}

function isUnset(address: Address | null): boolean {
  return address === null || isAddressEqual(address, zeroAddress);
}
