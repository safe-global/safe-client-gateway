// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  type Address,
  encodeFunctionData,
  getAddress,
  parseAbi,
  zeroAddress,
} from 'viem';
import {
  getProxyFactoryVersionDeployments,
  getSafeL2SingletonVersionDeployments,
  getSafeSingletonDeployments,
  getSafeSingletonVersionDeployments,
  getSafeToL2SetupVersionDeployments,
} from '#/domain/common/utils/deployments';
import type { CounterfactualSafeCreation } from '#/modules/counterfactual-safes/domain/entities/counterfactual-safe-registration.entity';
import { predictCounterfactualSafeAddress } from '#/modules/counterfactual-safes/domain/helpers/counterfactual-safe-address.helper';
import { createCounterfactualSafeDtoBuilder } from '#/modules/counterfactual-safes/routes/entities/__tests__/create-counterfactual-safe.dto.builder';
import { toCounterfactualSafeRegistration } from '#/modules/counterfactual-safes/routes/helpers/counterfactual-safe-registration.helper';

const ACROSS_OWNERS: Array<Address> = [
  '0x837219D7a9C666F5542c4559Bf17D7B804E5c5fe',
  '0x2B9CAc7a18C70cBB6F6639571785b70a41B8AE03',
  '0x996267d7d1B7f5046543feDe2c2Db473Ed4f65e9',
  '0xe767C1fCbeC2F9B3a229B82bBC8aa21baC09BDB4',
  '0x4851ec4e5A5B392328b825ecD94aF1cA93Fd609e',
];

// Safes deployed on-chain: the address is the one the factory emitted.
const DEPLOYED_SAFES: Array<{
  name: string;
  address: Address;
  creation: CounterfactualSafeCreation;
}> = [
  {
    // Across Protocol, OP Mainnet (broadcast/DeploySafe.s.sol/10 in across-protocol/contracts)
    name: '1.4.1, EVM factory, L2 singleton',
    address: '0xd396CcB6770EAB84045c9Bce2939c478639E2A7F',
    creation: {
      factoryAddress: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
      masterCopy: '0x29fcB43b46531BcA003ddC8FCB67FFE91900C762',
      saltNonce: '0',
      safeVersion: '1.4.1',
      threshold: 3,
      owners: ACROSS_OWNERS,
      fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
  {
    // Across Protocol, Ethereum (broadcast/DeploySafe.s.sol/1 in across-protocol/contracts)
    name: '1.4.1, EVM factory, L1 singleton',
    address: '0x4c45F70B1d9a7A6D1984daccAd74D0E973B73F01',
    creation: {
      factoryAddress: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
      masterCopy: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
      saltNonce: '0',
      safeVersion: '1.4.1',
      threshold: 3,
      owners: ACROSS_OWNERS,
      fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
  {
    // Goerli, tx 0xe721f11f27a1268af2be6b26e0952bdb6b7c000b294214004edbe8188f6f33f0 (broadcast/SafeFactory.s.sol/5 in yabalaban/ethglobal-online-oct)
    name: '1.3.0, EVM factory, L1 singleton',
    address: '0x53879d88449e7DbC5B789dD510E4c9fF384B04ca',
    creation: {
      factoryAddress: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2',
      masterCopy: '0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552',
      saltNonce: '1337',
      safeVersion: '1.3.0',
      threshold: 1,
      owners: [
        '0xE432a8314d971441Ad7700e8b45d66cC326CE517',
        '0x030D144c32B519B497e756F488Fdc98747201029',
      ],
      fallbackHandler: zeroAddress,
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
  {
    // Sepolia, tx 0x8ccb6a3738bee146e3bc8c49084cc3b719b2c780ee39aae72c62f824a5383703 (broadcast/Deploy.s.sol/11155111 in yzhou1031/hot-wallet-guard)
    name: '1.5.0, EVM factory, L1 singleton',
    address: '0x335191a31CC31aD5aA4afE6c3afb5F152034b8f0',
    creation: {
      factoryAddress: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
      masterCopy: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b',
      saltNonce: '1796086236',
      safeVersion: '1.5.0',
      threshold: 2,
      owners: [
        '0x41302D8E5c879960D4C26646cE1E53A4267FE18F',
        '0xA1dd10323723008dE58e437B2831B86612F815C9',
        '0xE2Bc3A5A71289C05d09bC317c63E4b5692670c27',
      ],
      fallbackHandler: zeroAddress,
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
  {
    // Chain 46630, tx 0xe1a75b0750eeb207c842b269c7222b74918b5925e0c9422b36e5c3bdc2cfeae1 (broadcast/CreateSafe.s.sol/46630 in 0xFlicker/backed-by-fans)
    name: '1.5.0, EVM factory, L2 singleton',
    address: '0xeAA4B38A99f766117C1D493a21012fec25f70505',
    creation: {
      factoryAddress: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
      masterCopy: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
      saltNonce:
        '10134889938497274737226938270776849895339841006549435615881202163658512128876',
      safeVersion: '1.5.0',
      threshold: 1,
      owners: ['0xbE0032Fc13718aB554236c3Bd9446F6b5c9b9027'],
      fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
  {
    // zkSync Era, tx 0xa98489a0771e919bc0263642361eb5ab3358356ab324ed8103519291a4620547
    name: '1.3.0, EraVM factory',
    address: '0xb0957F0ee647008D90bbc3e224B21298a8ef2adE',
    creation: {
      factoryAddress: '0xDAec33641865E4651fB43181C6DB6f7232Ee91c2',
      masterCopy: '0x1727c2c531cf966f902E5927b98490fDFb3b2b70',
      saltNonce: '0',
      safeVersion: '1.3.0',
      threshold: 1,
      owners: ['0x4cF25c77De50baBAB44c6BcC76D88624DDb3EbBE'],
      fallbackHandler: '0x2f870a80647BbC554F3a0EBD093f11B4d2a7492A',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: '0x5afe7A11E7000000000000000000000000000000',
    },
  },
  {
    // Across Protocol, zkSync Era (broadcast/DeploySafe.s.sol/324 in across-protocol/contracts)
    name: '1.4.1, EraVM factory',
    address: '0x396eC04b105587E9DC1a13D27F28D99262f74910',
    creation: {
      factoryAddress: '0xc329D02fd8CB2fc13aa919005aF46320794a8629',
      masterCopy: '0x610fcA2e0279Fa1F8C00c8c2F71dF522AD469380',
      saltNonce: '0',
      safeVersion: '1.4.1',
      threshold: 3,
      owners: ACROSS_OWNERS,
      fallbackHandler: '0x9301E98DD367135f21bdF66f342A249c9D5F9069',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: zeroAddress,
      payment: '0',
      paymentReceiver: zeroAddress,
    },
  },
];

// Parameters as the web app builds and sends them, with the address it predicts.
const WEB_APP_SAFES: Array<{
  name: string;
  address: Address;
  creation: CounterfactualSafeCreation;
}> = [
  {
    name: '1.3.0, L2 singleton',
    address: '0x777c06c36d91FB28d116583Df103e4683d5FE5af',
    creation: {
      factoryAddress: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2',
      masterCopy: '0x3E5c63644E683549055b9Be8653de26E0B4CD36E',
      saltNonce: '1733150291427',
      safeVersion: '1.3.0',
      threshold: 1,
      owners: ACROSS_OWNERS.slice(0, 2),
      fallbackHandler: '0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4',
      setupTo: zeroAddress,
      setupData: '0x',
      paymentToken: null,
      payment: null,
      paymentReceiver: '0x5afe7A11E7000000000000000000000000000000',
    },
  },
  {
    name: '1.4.1, L1 singleton migrated to L2 in setup',
    address: '0xb55adEba2829F7B00c7f4c881950962548c2563c',
    creation: {
      factoryAddress: '0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67',
      masterCopy: '0x41675C099F32341bf84BFc5382aF534df5C7461a',
      saltNonce: '1733150291428',
      safeVersion: '1.4.1',
      threshold: 2,
      owners: ACROSS_OWNERS.slice(0, 2),
      fallbackHandler: '0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99',
      setupTo: '0xBD89A1CE4DDe368FFAB0eC35506eEcE0b1fFdc54',
      setupData:
        '0xfe51f64300000000000000000000000029fcb43b46531bca003ddc8fcb67ffe91900c762',
      paymentToken: null,
      payment: null,
      paymentReceiver: '0x5afe7A11E7000000000000000000000000000000',
    },
  },
  {
    name: '1.5.0, L1 singleton migrated to L2 in setup',
    address: '0x7991a8786d3138603c2F957ec5cB5c07C74f6B6d',
    creation: {
      factoryAddress: '0x14F2982D601c9458F93bd70B218933A6f8165e7b',
      masterCopy: '0xFf51A5898e281Db6DfC7855790607438dF2ca44b',
      saltNonce: '1765720000000',
      safeVersion: '1.5.0',
      threshold: 1,
      owners: ACROSS_OWNERS.slice(0, 2),
      fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
      setupTo: '0x900C7589200010D6C6eCaaE5B06EBe653bc2D82a',
      setupData:
        '0xfe51f643000000000000000000000000edd160febbd92e350d4d398fb636302fccd67c7e',
      paymentToken: null,
      payment: null,
      paymentReceiver: '0x5afe7A11E7000000000000000000000000000000',
    },
  },
];

function buildCreation(): CounterfactualSafeCreation {
  return toCounterfactualSafeRegistration(
    createCounterfactualSafeDtoBuilder().build(),
  );
}

function randomAddress(): Address {
  return getAddress(faker.finance.ethereumAddress());
}

const setupToL2Abi = parseAbi(['function setupToL2(address l2Singleton)']);

describe('predictCounterfactualSafeAddress', () => {
  it.each(DEPLOYED_SAFES)(
    'predicts the address of a deployed Safe ($name)',
    ({ creation, address }) => {
      expect(predictCounterfactualSafeAddress(creation)).toBe(address);
    },
  );

  it.each(WEB_APP_SAFES)(
    'predicts the address the web app predicts ($name)',
    ({ creation, address }) => {
      expect(predictCounterfactualSafeAddress(creation)).toBe(address);
    },
  );

  it('predicts the same address for omitted and zero optional fields', () => {
    const creation = {
      ...buildCreation(),
      fallbackHandler: null,
      setupTo: null,
      paymentToken: null,
      payment: null,
      paymentReceiver: null,
    };

    expect(
      predictCounterfactualSafeAddress({
        ...creation,
        fallbackHandler: zeroAddress,
        setupTo: zeroAddress,
        paymentToken: zeroAddress,
        payment: '0',
        paymentReceiver: zeroAddress,
      }),
    ).toBe(predictCounterfactualSafeAddress(creation));
  });

  it.each([
    {
      field: 'owners',
      change: (): Partial<CounterfactualSafeCreation> => ({
        owners: [randomAddress()],
      }),
    },
    {
      field: 'threshold',
      change: (
        creation: CounterfactualSafeCreation,
      ): Partial<CounterfactualSafeCreation> => ({
        threshold: creation.threshold + 1,
      }),
    },
    {
      field: 'saltNonce',
      change: (): Partial<CounterfactualSafeCreation> => ({
        saltNonce: faker.string.numeric({
          length: 14,
          allowLeadingZeros: false,
        }),
      }),
    },
    {
      field: 'paymentReceiver',
      change: (): Partial<CounterfactualSafeCreation> => ({
        paymentReceiver: randomAddress(),
      }),
    },
    {
      field: 'payment',
      change: (): Partial<CounterfactualSafeCreation> => ({
        payment: faker.string.numeric({ length: 3, allowLeadingZeros: false }),
      }),
    },
  ])('predicts a different address when the $field changes', ({ change }) => {
    const creation = buildCreation();

    expect(
      predictCounterfactualSafeAddress({ ...creation, ...change(creation) }),
    ).not.toBe(predictCounterfactualSafeAddress(creation));
  });

  it.each([
    {
      name: 'the proxy factory is not an official deployment',
      change: (): Partial<CounterfactualSafeCreation> => ({
        factoryAddress: randomAddress(),
      }),
    },
    {
      name: 'the singleton is not an official deployment',
      change: (): Partial<CounterfactualSafeCreation> => ({
        masterCopy: randomAddress(),
      }),
    },
    {
      name: 'the singleton is of another Safe version',
      change: (): Partial<CounterfactualSafeCreation> => ({
        masterCopy: getSafeSingletonDeployments({
          chainId: '1',
          version: '1.3.0',
        })[0],
      }),
    },
    {
      name: 'the fallback handler is not an official deployment',
      change: (): Partial<CounterfactualSafeCreation> => ({
        fallbackHandler: randomAddress(),
      }),
    },
    {
      name: 'the setup call targets another contract',
      change: (): Partial<CounterfactualSafeCreation> => ({
        setupTo: randomAddress(),
        setupData: '0x',
      }),
    },
    {
      name: 'the setup call migrates to a singleton that is not official',
      change: (): Partial<CounterfactualSafeCreation> => ({
        setupTo: getSafeToL2SetupVersionDeployments({
          version: '1.4.1',
          deploymentTypes: ['canonical'],
        })[0],
        setupData: encodeFunctionData({
          abi: setupToL2Abi,
          functionName: 'setupToL2',
          args: [randomAddress()],
        }),
      }),
    },
    {
      name: 'the singleton is the zksync deployment next to an EVM factory',
      change: (): Partial<CounterfactualSafeCreation> => ({
        masterCopy: getSafeL2SingletonVersionDeployments({
          version: '1.4.1',
          deploymentTypes: ['zksync'],
        })[0],
      }),
    },
    {
      name: 'the singleton is an EVM deployment next to the EraVM factory',
      change: (): Partial<CounterfactualSafeCreation> => ({
        factoryAddress: getProxyFactoryVersionDeployments({
          version: '1.4.1',
          deploymentTypes: ['zksync'],
        })[0],
        fallbackHandler: null,
      }),
    },
    {
      name: 'the contracts are of another Safe version',
      change: (): Partial<CounterfactualSafeCreation> => ({
        safeVersion: '1.3.0',
      }),
    },
  ])('returns null when $name', ({ change }) => {
    expect(
      predictCounterfactualSafeAddress({ ...buildCreation(), ...change() }),
    ).toBeNull();
  });

  it('returns null for official contracts of a version without a supported proxy factory', () => {
    const version = {
      version: '1.1.1',
      deploymentTypes: ['canonical'] as const,
    };

    expect(
      predictCounterfactualSafeAddress({
        ...buildCreation(),
        factoryAddress: getProxyFactoryVersionDeployments(version)[0],
        masterCopy: getSafeSingletonVersionDeployments(version)[0],
        safeVersion: version.version,
        fallbackHandler: null,
      }),
    ).toBeNull();
  });
});
