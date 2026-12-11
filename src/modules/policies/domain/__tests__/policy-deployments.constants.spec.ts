// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  getSafePolicyGuardDeployments as _getSafePolicyGuardDeployments,
  getAllowedModulePolicyDeployment,
  getERC20ApprovePolicyDeployment,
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

const POLICY_ENGINE_VERSION = '1.0.0';
const GUARD_ENFORCED_POLICY_TYPES = [
  PolicyType.Allow,
  PolicyType.Deny,
  PolicyType.Cosigner,
  PolicyType.Erc20Transfer,
  PolicyType.MultiSend,
  PolicyType.NativeTransfer,
];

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

      expect(contracts).toHaveLength(GUARD_ENFORCED_POLICY_TYPES.length);
      expect(new Set(contracts).size).toBe(contracts.length);
    });

    it('should return no contract off the policy-engine chains', () => {
      expect(getPolicyContracts(nonPolicyEngineChainId)).toEqual([]);
    });
  });

  describe('getPolicyTypeOfContract', () => {
    it.each(GUARD_ENFORCED_POLICY_TYPES)(
      'should return %s for the contract that enforces it',
      (type) => {
        const policyContract = getPolicyContractOfType(chainId, type);

        expect(getPolicyTypeOfContract(chainId, policyContract)).toBe(type);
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
        faker.helpers.arrayElement(GUARD_ENFORCED_POLICY_TYPES),
      );

      expect(
        getPolicyTypeOfContract(nonPolicyEngineChainId, policyContract),
      ).toBeNull();
    });
  });
});
