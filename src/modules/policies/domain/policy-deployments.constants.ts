// SPDX-License-Identifier: FSL-1.1-MIT
import {
  getSafePolicyGuardDeployments as _getSafePolicyGuardDeployments,
  type DeploymentFilter,
  getAllowPolicyDeployment,
  getCoSignerPolicyDeployment,
  getDenyPolicyDeployment,
  getERC20TransferPolicyDeployment,
  getMultiSendPolicyDeployment,
  getNativeTransferPolicyDeployment,
} from '@safe-global/safe-modules-deployments';
import { type Address, getAddress, isAddressEqual } from 'viem';
import { PolicyType } from '#/modules/policies/domain/entities/policy-type.entity';

/**
 * The policy-engine release CGW recognises. Every address below comes from
 * `@safe-global/safe-modules-deployments` at this version.
 */
const POLICY_ENGINE_FILTER = {
  version: '1.0.0',
  released: true,
} satisfies DeploymentFilter;

/**
 * The policy types CGW reports, each with the package getter of the contract
 * that enforces it. A policy contract the package publishes but this list
 * omits stays unknown to CGW.
 */
const POLICY_DEPLOYMENT_GETTERS: ReadonlyArray<{
  type: PolicyType;
  getDeployment: typeof getAllowPolicyDeployment;
}> = [
  { type: PolicyType.Allow, getDeployment: getAllowPolicyDeployment },
  { type: PolicyType.Deny, getDeployment: getDenyPolicyDeployment },
  { type: PolicyType.Cosigner, getDeployment: getCoSignerPolicyDeployment },
  {
    type: PolicyType.Erc20Transfer,
    getDeployment: getERC20TransferPolicyDeployment,
  },
  { type: PolicyType.MultiSend, getDeployment: getMultiSendPolicyDeployment },
  {
    type: PolicyType.NativeTransfer,
    getDeployment: getNativeTransferPolicyDeployment,
  },
];

/** The chains a `SafePolicyGuard` is published on. */
export const POLICY_ENGINE_CHAIN_IDS: ReadonlySet<string> = new Set(
  _getSafePolicyGuardDeployments(POLICY_ENGINE_FILTER).flatMap((deployment) =>
    Object.keys(deployment.networkAddresses),
  ),
);

/**
 * The `SafePolicyGuard` deployments on the chain, one per delay and expiry
 * configuration; none off the policy-engine chains.
 */
export function getSafePolicyGuardDeployments(chainId: string): Array<Address> {
  return _getSafePolicyGuardDeployments({
    ...POLICY_ENGINE_FILTER,
    network: chainId,
  }).flatMap((deployment) => {
    const address = deployment.networkAddresses[chainId];
    return address ? [getAddress(address)] : [];
  });
}

function getPolicyDeployments(
  chainId: string,
): Array<{ type: PolicyType; address: Address }> {
  return POLICY_DEPLOYMENT_GETTERS.flatMap(({ type, getDeployment }) => {
    const address = getDeployment({ ...POLICY_ENGINE_FILTER, network: chainId })
      ?.networkAddresses[chainId];
    return address ? [{ type, address: getAddress(address) }] : [];
  });
}

/** The policy contracts CGW knows on the chain; none off the policy-engine chains. */
export function getPolicyContracts(chainId: string): Array<Address> {
  return getPolicyDeployments(chainId).map(({ address }) => address);
}

/**
 * The policy type a policy contract on the chain enforces, or `null` for a
 * contract CGW does not know.
 */
export function getPolicyTypeOfContract(
  chainId: string,
  policyContract: Address,
): PolicyType | null {
  const match = getPolicyDeployments(chainId).find((deployment) =>
    isAddressEqual(deployment.address, policyContract),
  );

  return match?.type ?? null;
}
