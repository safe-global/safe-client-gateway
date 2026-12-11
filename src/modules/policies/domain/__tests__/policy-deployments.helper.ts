// SPDX-License-Identifier: FSL-1.1-MIT
import type { Address } from 'viem';
import type { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';
import {
  getPolicyContracts,
  getPolicyTypeOfContract,
} from '#/modules/policies/domain/policy-deployments.constants';

/** The policy contract that enforces the policy type on the chain. */
export function getPolicyContractOfType(
  chainId: string,
  type: PolicyType,
): Address {
  const policyContract = getPolicyContracts(chainId).find(
    (address) => getPolicyTypeOfContract(chainId, address) === type,
  );
  if (!policyContract) {
    throw new Error(`No ${type} policy contract on chain ${chainId}`);
  }
  return policyContract;
}
