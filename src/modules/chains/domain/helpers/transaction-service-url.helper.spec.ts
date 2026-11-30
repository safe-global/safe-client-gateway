// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { DataSourceError } from '#/domain/errors/data-source.error';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';
import { getTransactionServiceUrl } from '#/modules/chains/domain/helpers/transaction-service-url.helper';

describe('getTransactionServiceUrl', () => {
  it('returns the public Transaction Service URL when VPC URLs are off', () => {
    const chain = chainBuilder().build();

    expect(getTransactionServiceUrl(chain, false)).toBe(
      chain.transactionService,
    );
  });

  it('returns the public Transaction Service URL when VPC URLs are off and the chain has no VPC URL', () => {
    const chain = chainBuilder()
      .with('vpcTransactionService', undefined)
      .build();

    expect(getTransactionServiceUrl(chain, false)).toBe(
      chain.transactionService,
    );
  });

  it('returns the VPC Transaction Service URL when VPC URLs are on', () => {
    const vpcTransactionService = faker.internet.url({ appendSlash: false });
    const chain = chainBuilder()
      .with('vpcTransactionService', vpcTransactionService)
      .build();

    expect(getTransactionServiceUrl(chain, true)).toBe(vpcTransactionService);
  });

  it('throws a 503 DataSourceError when VPC URLs are on and the chain has no VPC URL', () => {
    const chain = chainBuilder()
      .with('vpcTransactionService', undefined)
      .build();

    const act = (): string => getTransactionServiceUrl(chain, true);

    expect(act).toThrow(DataSourceError);
    expect(act).toThrow(
      expect.objectContaining({
        message: `Transaction Service is not configured for chain ${chain.chainId}`,
        code: HttpStatus.SERVICE_UNAVAILABLE,
      }),
    );
  });
});
