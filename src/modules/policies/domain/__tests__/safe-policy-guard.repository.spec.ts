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

  it("should read the guard's DELAY and EXPIRY", async () => {
    const delay = faker.number.int({ min: 1, max: 86_400 });
    const expiry = faker.number.int({ min: 1, max: 604_800 });
    client.readContract.mockImplementation(
      (args) =>
        Promise.resolve(
          BigInt(args.functionName === 'DELAY' ? delay : expiry),
        ) as ReturnType<PublicClient['readContract']>,
    );

    await expect(target.getWindow({ chainId, guard })).resolves.toEqual({
      delay,
      expiry,
    });
    expect(blockchainApiManager.getApi).toHaveBeenCalledWith(chainId);
    for (const functionName of ['DELAY', 'EXPIRY']) {
      expect(client.readContract).toHaveBeenCalledWith({
        address: guard,
        abi: SafePolicyGuardAbi,
        functionName,
      });
    }
  });

  it('should fail when either cannot be read', async () => {
    const error = new Error('execution reverted');
    client.readContract.mockRejectedValue(error);

    await expect(target.getWindow({ chainId, guard })).rejects.toBe(error);
  });
});
