// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import { DataSourceError } from '#/domain/errors/data-source.error';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';

/**
 * Picks the Transaction Service URL a datasource calls for a chain.
 *
 * @param chain - The chain read from the Config Service
 * @param useVpcUrl - Whether to call the in-cluster Transaction Service URL
 * @returns The Transaction Service base URL
 * @throws {DataSourceError} 503 if `useVpcUrl` is on and the chain has no in-cluster URL
 */
export function getTransactionServiceUrl(
  chain: Chain,
  useVpcUrl: boolean,
): string {
  if (!useVpcUrl) {
    return chain.transactionService;
  }
  if (!chain.vpcTransactionService) {
    throw new DataSourceError(
      `Transaction Service is not configured for chain ${chain.chainId}`,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
  return chain.vpcTransactionService;
}
