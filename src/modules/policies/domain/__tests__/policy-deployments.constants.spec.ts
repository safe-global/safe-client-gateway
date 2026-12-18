// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  getSafePolicyGuardDeployments as _getSafePolicyGuardDeployments,
  getAllowedModulePolicyDeployment,
  getAllowPolicyDeployment,
  getCoSignerPolicyDeployment,
  getDenyPolicyDeployment,
  getERC20ApprovePolicyDeployment,
  getERC20TransferPolicyDeployment,
  getMultiSendPolicyDeployment,
  getNativeTransferPolicyDeployment,
} from '@safe-global/safe-modules-deployments';
import { getAddress } from 'viem';
import { getPolicyContractOfType } from '#/modules/policies/domain/__tests__/policy-deployments.helper';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import {
  getPolicyContracts,
  getPolicyTypeOfContract,
  getSafePolicyGuardDeployments,
  POLICY_ENGINE_CHAIN_IDS,
} from '#/modules/policies/domain/policy-deployments.constants';
import { GUARD_POLICY_TYPES } from '#/modules/policies/domain/utils/policy.utils';

const POLICY_ENGINE_VERSION = '1.0.0';
// The package getter of the contract that enforces each policy type.
const PUBLISHED_POLICY_GETTERS = [
  [PolicyType.Allow, getAllowPolicyDeployment],
  [PolicyType.Deny, getDenyPolicyDeployment],
  [PolicyType.Cosigner, getCoSignerPolicyDeployment],
  [PolicyType.Erc20Transfer, getERC20TransferPolicyDeployment],
  [PolicyType.MultiSend, getMultiSendPolicyDeployment],
  [PolicyType.NativeTransfer, getNativeTransferPolicyDeployment],
] as const;

describe('policy deployments', () => {
  const chainId = faker.helpers.arrayElement([...POLICY_ENGINE_CHAIN_IDS]);
  // No chain has an ID this long, so the package publishes nothing on it.
  const nonPolicyEngineChainId = faker.string.numeric({
    length: 20,
    allowLeadingZeros: false,
  });

  describe('POLICY_ENGINE_CHAIN_IDS', () => {
    it('should hold the chains a SafePolicyGuard is published on', () => {
      expect(POLICY_ENGINE_CHAIN_IDS.size).toBeGreaterThan(0);
      expect(POLICY_ENGINE_CHAIN_IDS.has(nonPolicyEngineChainId)).toBe(false);
    });
  });

  describe('getSafePolicyGuardDeployments', () => {
    it('should return every published guard configuration on the chain', () => {
      const expected = _getSafePolicyGuardDeployments({
        network: chainId,
        version: POLICY_ENGINE_VERSION,
      }).map((deployment) => deployment.networkAddresses[chainId]);

      const guards = getSafePolicyGuardDeployments(chainId);

      expect(guards.length).toBeGreaterThan(0);
      expect(guards).toStrictEqual(expected.map((guard) => getAddress(guard)));
    });

    it('should return no guard off the policy-engine chains', () => {
      expect(getSafePolicyGuardDeployments(nonPolicyEngineChainId)).toEqual([]);
    });
  });

  describe('getPolicyContracts', () => {
    it('should return one contract per guard-enforced policy type', () => {
      const contracts = getPolicyContracts(chainId);

      expect(contracts).toHaveLength(GUARD_POLICY_TYPES.length);
      expect(new Set(contracts).size).toBe(contracts.length);
    });

    it('should return no contract off the policy-engine chains', () => {
      expect(getPolicyContracts(nonPolicyEngineChainId)).toEqual([]);
    });
  });

  describe('getPolicyTypeOfContract', () => {
    it('should be checked for every guard-enforced policy type', () => {
      const types = PUBLISHED_POLICY_GETTERS.map(([type]) => type);

      expect([...types].sort()).toStrictEqual([...GUARD_POLICY_TYPES].sort());
    });

    it.each(PUBLISHED_POLICY_GETTERS)(
      'should return %s for the published contract that enforces it',
      (type, getDeployment) => {
        const address = getDeployment({
          network: chainId,
          version: POLICY_ENGINE_VERSION,
        })?.networkAddresses[chainId];

        expect(address).toBeDefined();
        expect(
          getPolicyTypeOfContract(chainId, getAddress(address ?? '')),
        ).toBe(type);
      },
    );

    it('should return null for an unknown contract', () => {
      const policyContract = getAddress(faker.finance.ethereumAddress());

      expect(getPolicyTypeOfContract(chainId, policyContract)).toBeNull();
    });

    it.each([
      ['AllowedModulePolicy', getAllowedModulePolicyDeployment],
      ['ERC20ApprovePolicy', getERC20ApprovePolicyDeployment],
    ])(
      'should return null for the published %s, which CGW does not report',
      (_, getDeployment) => {
        const address = getDeployment({
          network: chainId,
          version: POLICY_ENGINE_VERSION,
        })?.networkAddresses[chainId];

        expect(address).toBeDefined();
        expect(
          getPolicyTypeOfContract(chainId, getAddress(address ?? '')),
        ).toBeNull();
      },
    );

    it('should return null off the policy-engine chains', () => {
      const policyContract = getPolicyContractOfType(
        chainId,
        faker.helpers.arrayElement(GUARD_POLICY_TYPES),
      );

      expect(
        getPolicyTypeOfContract(nonPolicyEngineChainId, policyContract),
      ).toBeNull();
    });
  });
});
