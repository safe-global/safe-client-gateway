// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import type { Address } from 'viem';
import type { MockedObject } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import type { IChainsRepository } from '#/modules/chains/domain/chains.repository.interface';
import type { Chain } from '#/modules/chains/domain/entities/chain.entity';
import { positionBuilder } from '#/modules/positions/domain/entities/__tests__/position.builder';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';
import type { IPositionsRepository } from '#/modules/positions/domain/positions.repository.interface';
import type { Position } from '#/modules/positions/routes/entities/position.entity';
import type { PositionGroup } from '#/modules/positions/routes/entities/position-group.entity';
import type { Protocol } from '#/modules/positions/routes/entities/protocol.entity';
import { PositionsService } from '#/modules/positions/routes/positions.service';
import { NULL_ADDRESS } from '#/routes/common/constants';

const positionsRepoMock = vi.mocked({
  getPositions: vi.fn(),
} as MockedObject<IPositionsRepository>);

const chainsRepoMock = vi.mocked({
  getChain: vi.fn(),
} as MockedObject<IChainsRepository>);

describe('PositionsService', () => {
  let service: PositionsService;

  beforeEach(() => {
    vi.resetAllMocks();

    const configurationService = new FakeConfigurationService();
    // About 0.01 USD in each currency, so 50 USD is about 0.001 BTC.
    configurationService.set('positions.filters.dustThresholds', {
      USD: 0.01,
      BTC: 0.000_000_2,
    });
    service = new PositionsService(
      positionsRepoMock,
      chainsRepoMock,
      configurationService,
    );

    chainsRepoMock.getChain.mockResolvedValue({
      chainId: '1',
      nativeCurrency: {
        decimals: 18,
        symbol: 'ETH',
        name: 'Ether',
        logoUri: 'eth.png',
      },
    } as Chain);
  });

  it('groups by protocol/name and displays individual positions, loans already negated in fiatTotal', async () => {
    const aaveDeposit = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDC')
      .with('position_type', PositionType.deposit)
      .with('balance', '100')
      .with('fiatBalance', '100')
      .build();

    const aaveLoan = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDC')
      .with('position_type', PositionType.loan)
      .with('balance', '40')
      .with('fiatBalance', '-40')
      .build();

    const nativeDeposit = positionBuilder()
      .with('protocol', null)
      .with('name', 'ETH')
      .with('tokenAddress', null)
      .with('position_type', PositionType.deposit)
      .with('balance', '2')
      .with('fiatBalance', '6000')
      .with('fiatConversion', '3000')
      .build();

    positionsRepoMock.getPositions.mockResolvedValue([
      aaveDeposit,
      aaveLoan,
      nativeDeposit,
    ]);

    const res = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(res.map((p) => p.protocol).sort()).toEqual(['Aave', 'unknown']);

    const aave = res.find((p) => p.protocol === 'Aave') as Protocol;
    expect(aave).toEqual(
      expect.objectContaining({
        protocol: 'Aave',
        protocol_metadata: expect.anything(),
        fiatTotal: '60',
        items: expect.arrayContaining([
          expect.objectContaining({
            name: 'USDC',
            items: expect.arrayContaining([
              expect.objectContaining({
                position_type: PositionType.deposit,
                balance: '100',
                fiatBalance: '100',
                tokenInfo: expect.objectContaining({
                  type: 'ERC20',
                  address: expect.any(String),
                }),
              }),
              expect.objectContaining({
                position_type: PositionType.loan,
                balance: '40',
                fiatBalance: '-40',
              }),
            ]),
          }),
        ]),
      }),
    );

    const unknown = res.find((p) => p.protocol === 'unknown') as Protocol;
    expect(unknown).toEqual(
      expect.objectContaining({
        protocol: 'unknown',
        fiatTotal: '6000',
        items: expect.arrayContaining([
          expect.objectContaining({
            name: 'ETH',
            items: expect.arrayContaining([
              expect.objectContaining({
                position_type: PositionType.deposit,
                tokenInfo: expect.objectContaining({
                  type: 'NATIVE_TOKEN',
                  symbol: 'ETH',
                  address: expect.any(String),
                }),
              }),
            ]),
          }),
        ]),
      }),
    );
  });

  it('returns individual positions without aggregation by type', async () => {
    const aaveDeposit1 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDC')
      .with('position_type', PositionType.deposit)
      .with('balance', '10')
      .with('fiatBalance', '30')
      .build();

    const aaveDeposit2 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDC')
      .with('position_type', PositionType.deposit)
      .with('balance', '5')
      .with('fiatBalance', '15')
      .build();

    positionsRepoMock.getPositions.mockResolvedValue([
      aaveDeposit1,
      aaveDeposit2,
    ]);

    const res = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    const aave = res.find((p) => p.protocol === 'Aave') as Protocol;
    const usdcGroup = aave.items.find(
      (g) => g.name === 'USDC',
    ) as PositionGroup;

    expect(usdcGroup.items).toHaveLength(2);
    expect(usdcGroup.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          position_type: PositionType.deposit,
          balance: '10',
          fiatBalance: '30',
        }),
        expect.objectContaining({
          position_type: PositionType.deposit,
          balance: '5',
          fiatBalance: '15',
        }),
      ]),
    );

    expect(aave.fiatTotal).toBe('45');
  });

  it('creates separate PositionGroups per name within a protocol', async () => {
    const position1 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDC')
      .with('position_type', PositionType.deposit)
      .with('fiatBalance', '10')
      .build();

    const position2 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'DAI')
      .with('position_type', PositionType.deposit)
      .with('fiatBalance', '20')
      .build();
    positionsRepoMock.getPositions.mockResolvedValue([position1, position2]);

    const [aave] = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(aave.protocol).toBe('Aave');
    expect(aave.items.map((g) => g.name).sort()).toEqual(['DAI', 'USDC']);
    expect(aave.fiatTotal).toBe('30');
  });

  it('filters out dust positions and groups', async () => {
    const dustPosition = positionBuilder()
      .with('protocol', 'Compound')
      .with('name', 'cUSDC')
      .with('position_type', PositionType.deposit)
      .with('fiatBalance', '0.009')
      .build();

    const validPosition = positionBuilder()
      .with('protocol', 'Compound')
      .with('name', 'cDAI')
      .with('position_type', PositionType.deposit)
      .with('fiatBalance', '10')
      .build();

    positionsRepoMock.getPositions.mockResolvedValue([
      dustPosition,
      validPosition,
    ]);

    const [compound] = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(compound.items).toHaveLength(1);
    expect(compound.items[0].name).toBe('cDAI');
    expect(compound.fiatTotal).toBe('10');
  });

  it.each(['BTC', 'btc'])(
    'keeps a position of about 50 USD valued in %s, and drops dust',
    async (btc) => {
      const dustPosition = positionBuilder()
        .with('protocol', 'Compound')
        .with('name', 'cUSDC')
        .with('position_type', PositionType.deposit)
        .with('fiatBalance', '0.0000001')
        .build();
      const validPosition = positionBuilder()
        .with('protocol', 'Compound')
        .with('name', 'cDAI')
        .with('position_type', PositionType.deposit)
        .with('fiatBalance', '0.001')
        .build();
      positionsRepoMock.getPositions.mockResolvedValue([
        dustPosition,
        validPosition,
      ]);

      const [compound] = await service.getPositions({
        chainId: '1',
        safeAddress: faker.finance.ethereumAddress() as Address,
        fiatCode: btc,
      });

      expect(compound.items.map(({ name }) => name)).toEqual(['cDAI']);
    },
  );

  it('fails instead of filtering with a currency that has no threshold', async () => {
    positionsRepoMock.getPositions.mockResolvedValue([
      positionBuilder().build(),
    ]);

    await expect(
      service.getPositions({
        chainId: '1',
        safeAddress: faker.finance.ethereumAddress() as Address,
        fiatCode: 'XYZ',
      }),
    ).rejects.toThrow('No dust threshold for currency XYZ');
  });

  it('filters out entire protocols when only dust positions are present', async () => {
    const dustPosition = positionBuilder()
      .with('protocol', 'Yearn')
      .with('name', 'yvUSDC')
      .with('position_type', PositionType.deposit)
      .with('fiatBalance', null)
      .build();

    positionsRepoMock.getPositions.mockResolvedValue([dustPosition]);

    const res = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(res).toEqual([]);
  });

  it('loans already negated in fiatTotal but balances remain positive', async () => {
    const deposit = positionBuilder()
      .with('protocol', 'Maker')
      .with('name', 'ETH')
      .with('position_type', PositionType.deposit)
      .with('balance', '2')
      .with('fiatBalance', '6000')
      .build();
    const loan = positionBuilder()
      .with('protocol', 'Maker')
      .with('name', 'ETH')
      .with('position_type', PositionType.loan)
      .with('balance', '1')
      .with('fiatBalance', '-1500')
      .build();
    positionsRepoMock.getPositions.mockResolvedValue([deposit, loan]);

    const [maker] = await service.getPositions({
      chainId: '1',
      safeAddress: '0x1' as Address,
      fiatCode: 'USD',
    });

    const items = (maker.items.find((g) => g.name === 'ETH') as PositionGroup)
      .items;
    const loanItem = items.find(
      (i) => i.position_type === PositionType.loan,
    ) as Position;
    expect(loanItem.balance).toBe('1');
    expect(maker.fiatTotal).toBe('4500');
  });

  it('maps native token with NULL_ADDRESS and NATIVE_TOKEN type', async () => {
    const native = positionBuilder()
      .with('protocol', null)
      .with('name', 'ETH')
      .with('tokenAddress', null)
      .with('position_type', PositionType.deposit)
      .with('balance', '1')
      .with('fiatBalance', '3000')
      .build();
    positionsRepoMock.getPositions.mockResolvedValue([native]);

    const [unknown] = await service.getPositions({
      chainId: '1',
      safeAddress: '0x1' as Address,
      fiatCode: 'USD',
    });

    const item = unknown.items[0].items[0];
    expect(item.tokenInfo).toEqual(
      expect.objectContaining({
        type: 'NATIVE_TOKEN',
        address: NULL_ADDRESS,
        symbol: 'ETH',
      }),
    );
    expect(unknown.fiatTotal).toBe('3000');
  });

  it('normalizes null fiatConversion to "0" in mapped output', async () => {
    const position = positionBuilder()
      .with('fiatBalance', '0.02')
      .with('fiatConversion', null)
      .with('position_type', PositionType.deposit)
      .build();
    positionsRepoMock.getPositions.mockResolvedValue([position]);

    const [protocol] = await service.getPositions({
      chainId: '1',
      safeAddress: '0x1' as Address,
      fiatCode: 'USD',
    });

    const item = protocol.items[0].items[0];
    expect(item.fiatBalance).toBe('0.02');
    expect(item.fiatConversion).toBe('0');
  });

  it('handles large numeric strings without aggregation', async () => {
    const big1 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDT')
      .with('position_type', PositionType.deposit)
      .with('balance', '1000000000000000')
      .with('fiatBalance', '2000000000000000')
      .build();
    const big2 = positionBuilder()
      .with('protocol', 'Aave')
      .with('name', 'USDT')
      .with('position_type', PositionType.deposit)
      .with('balance', '1')
      .with('fiatBalance', '2')
      .build();
    positionsRepoMock.getPositions.mockResolvedValue([big1, big2]);

    const [aave] = await service.getPositions({
      chainId: '1',
      safeAddress: '0x1' as Address,
      fiatCode: 'USD',
    });

    const usdtGroup = aave.items.find(
      (g) => g.name === 'USDT',
    ) as PositionGroup;
    expect(usdtGroup.items).toHaveLength(2);
    expect(usdtGroup.items[0].balance).toBe('1000000000000000');
    expect(usdtGroup.items[0].fiatBalance).toBe('2000000000000000');
    expect(usdtGroup.items[1].balance).toBe('1');
    expect(usdtGroup.items[1].fiatBalance).toBe('2');
  });

  it('returns empty array when repository yields no positions', async () => {
    positionsRepoMock.getPositions.mockResolvedValue([]);
    const res = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });
    expect(res).toEqual([]);
  });

  it('converts boolean refresh parameter to timestamp for repository', async () => {
    positionsRepoMock.getPositions.mockResolvedValue([]);

    // Test with refresh=true (should generate timestamp)
    await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
      refresh: true,
    });

    expect(positionsRepoMock.getPositions).toHaveBeenCalledWith(
      expect.objectContaining({
        refresh: expect.stringMatching(/^\d+$/), // Expect timestamp string
      }),
    );

    // Test with refresh=false (should generate empty string)
    await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
      refresh: false,
    });

    expect(positionsRepoMock.getPositions).toHaveBeenCalledWith(
      expect.objectContaining({
        refresh: '', // Expect empty string
      }),
    );

    // Test without refresh parameter (should generate empty string)
    await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(positionsRepoMock.getPositions).toHaveBeenCalledWith(
      expect.objectContaining({
        refresh: '', // Expect empty string when refresh is undefined
      }),
    );
  });

  it('handles positions with null fiatBalance24hChange when changes data is null', async () => {
    const position = positionBuilder()
      .with('protocol', 'TestProtocol')
      .with('name', 'TestToken')
      .with('position_type', PositionType.deposit)
      .with('balance', '100')
      .with('fiatBalance', '100')
      .with('fiatBalance24hChange', null)
      .build();

    positionsRepoMock.getPositions.mockResolvedValue([position]);

    const [protocol] = await service.getPositions({
      chainId: '1',
      safeAddress: faker.finance.ethereumAddress() as Address,
      fiatCode: 'USD',
    });

    expect(protocol.protocol).toBe('TestProtocol');
    const item = protocol.items[0].items[0];
    expect(item.fiatBalance24hChange).toBeNull();
  });
});
