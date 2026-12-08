// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { MockedObject } from 'vitest';
import type { IBalancesRepository } from '#/modules/balances/domain/balances.repository.interface';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { BalancesService } from '#/modules/balances/routes/balances.service';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import { chainBuilder } from '#/modules/chains/domain/entities/__tests__/chain.builder';

const mockBalancesRepository = vi.mocked({
  getBalances: vi.fn(),
} as MockedObject<IBalancesRepository>);

const mockChainsRepository = vi.mocked({
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>);

describe('BalancesService', () => {
  let service: BalancesService;

  beforeEach(() => {
    vi.resetAllMocks();
    service = new BalancesService(mockBalancesRepository, mockChainsRepository);
  });

  it('sums fiatTotal without float error', async () => {
    const chain = chainBuilder().build();
    mockChainsRepository.getChain.mockResolvedValue(chain);
    mockBalancesRepository.getBalances.mockResolvedValue([
      balanceBuilder().with('fiatBalance', '0.1').build(),
      balanceBuilder().with('fiatBalance', '0.2').build(),
    ]);

    const result = await service.getBalances({
      chainId: chain.chainId,
      safeAddress: getAddress(faker.finance.ethereumAddress()),
      fiatCode: faker.finance.currencyCode(),
      trusted: faker.datatype.boolean(),
      excludeSpam: faker.datatype.boolean(),
    });

    expect(result.fiatTotal).toBe('0.3');
  });
});
