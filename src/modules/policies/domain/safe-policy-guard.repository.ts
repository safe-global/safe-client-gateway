// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable } from '@nestjs/common';
import type { Address } from 'viem';
import { IBlockchainApiManager } from '#/domain/interfaces/blockchain-api.manager.interface';
import { SafePolicyGuardAbi } from '#/modules/policies/domain/contracts/decoders/safe-policy-guard-decoder.helper';
import type {
  ISafePolicyGuardRepository,
  SafePolicyGuardWindow,
} from '#/modules/policies/domain/safe-policy-guard.repository.interface';

@Injectable()
export class SafePolicyGuardRepository implements ISafePolicyGuardRepository {
  public constructor(
    @Inject(IBlockchainApiManager)
    private readonly blockchainApiManager: IBlockchainApiManager,
  ) {}

  public async getWindow(args: {
    chainId: string;
    guard: Address;
  }): Promise<SafePolicyGuardWindow> {
    const client = await this.blockchainApiManager.getApi(args.chainId);
    const [delay, expiry] = await Promise.all([
      client.readContract({
        address: args.guard,
        abi: SafePolicyGuardAbi,
        functionName: 'DELAY',
      }),
      client.readContract({
        address: args.guard,
        abi: SafePolicyGuardAbi,
        functionName: 'EXPIRY',
      }),
    ]);
    return { delay: Number(delay), expiry: Number(expiry) };
  }
}
