// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress, type PublicClient } from 'viem';
import type { MockedObject } from 'vitest';
import type { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import { SafePolicyGuardAbi } from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import { SafePolicyGuardRepository } from '#/modules/policies/domain/safe-policy-guard.repository';

const client = {
  readContract: vi.fn(),
} as MockedObject<Pick<PublicClient, 'readContract'>>;
const blockchainApiManager = {
  getApi: vi.fn(),
} as MockedObject<Pick<IBlockchainApiManager, 'getApi'>>;

describe('SafePolicyGuardRepository', () => {
  const target = new SafePolicyGuardRepository(
    blockchainApiManager as MockedObject<IBlockchainApiManager>,
  );
  const chainId = faker.string.numeric({ length: { min: 1, max: 6 } });
  const guard = getAddress(faker.finance.ethereumAddress());

  beforeEach(() => {
    vi.resetAllMocks();
    blockchainApiManager.getApi.mockResolvedValue(
      client as unknown as PublicClient,
    );
  });

  it("should read the guard's EXPIRY", async () => {
    const expiry = faker.number.int({ min: 1, max: 604_800 });
    client.readContract.mockResolvedValue(BigInt(expiry));

    await expect(target.getExpiry({ chainId, guard })).resolves.toBe(expiry);
    expect(blockchainApiManager.getApi).toHaveBeenCalledWith(chainId);
    expect(client.readContract).toHaveBeenCalledWith({
      address: guard,
      abi: SafePolicyGuardAbi,
      functionName: 'EXPIRY',
    });
  });

  it('should fail when it cannot be read', async () => {
    const error = new Error('execution reverted');
    client.readContract.mockRejectedValue(error);

    await expect(target.getExpiry({ chainId, guard })).rejects.toBe(error);
  });
});
