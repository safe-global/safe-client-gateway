// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import type { MockedObject } from 'vitest';
import { NetworkResponseError } from '#/datasources/network/entities/network.error.entity';
import type { INetworkService } from '#/datasources/network/network.service.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { rawify } from '#/validation/entities/raw.entity';

/**
 * Answers the Transaction Service deployment check of every chain: a Safe is
 * deployed if its address is in `deployedSafes`, and `failingSafes` make the
 * check fail.
 */
export function mockSafeDeployments(args: {
  networkService: MockedObject<INetworkService>;
  safeConfigUrl: string;
  deployedSafes?: Array<string>;
  failingSafes?: Array<string>;
}): void {
  const chainsUrl = `${args.safeConfigUrl}/api/v1/chains/`;
  const transactionService = chainBuilder().build().transactionService;

  args.networkService.get.mockImplementation(({ url }) => {
    if (url.startsWith(chainsUrl)) {
      const chain = chainBuilder()
        .with('chainId', url.slice(chainsUrl.length))
        .with('transactionService', transactionService)
        .with('vpcTransactionService', transactionService)
        .build();
      return Promise.resolve({ data: rawify(chain), status: HttpStatus.OK });
    }

    const safesUrl = `${transactionService}/api/v1/safes/`;
    if (url.startsWith(safesUrl)) {
      const address = url.slice(safesUrl.length, -1);
      if (args.failingSafes?.includes(address)) {
        return Promise.reject(
          new NetworkResponseError(
            new URL(url),
            { status: HttpStatus.INTERNAL_SERVER_ERROR } as Response,
            { message: faker.lorem.sentence() },
          ),
        );
      }
      if (args.deployedSafes?.includes(address)) {
        return Promise.resolve({
          data: rawify({ address }),
          status: HttpStatus.OK,
        });
      }
      return Promise.reject(
        new NetworkResponseError(
          new URL(url),
          { status: HttpStatus.NOT_FOUND } as Response,
          { message: faker.lorem.sentence() },
        ),
      );
    }

    return Promise.reject(new Error(`Unexpected URL: ${url}`));
  });
}
