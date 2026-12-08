// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { ZodError } from 'zod';
import { balanceBuilder } from '#/modules/balances/domain/entities/__tests__/balance.builder';
import { balanceTokenBuilder } from '#/modules/balances/domain/entities/__tests__/balance.token.builder';
import {
  chainBuilder,
  otherChainIdBuilder,
} from '#/modules/chains/domain/entities/__tests__/chain.builder';
import {
  holdingsFromBalances,
  holdingsFromPortfolio,
} from '#/modules/month-end-balances/domain/fetching/month-end-holdings.mapper';
import { appBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-balance.builder';
import { appPositionBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position.builder';
import { appPositionGroupBuilder } from '#/modules/portfolio/domain/entities/__tests__/app-position-group.builder';
import { tokenBalanceBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-balance.builder';
import { tokenInfoBuilder } from '#/modules/portfolio/domain/entities/__tests__/token-info.builder';
import {
  PositionType,
  PositionTypes,
} from '#/modules/positions/domain/entities/position-type.entity';

describe('holdingsFromPortfolio', () => {
  const chainId = faker.string.numeric(3);
  const otherChainId = otherChainIdBuilder(chainId);

  function token(args: { chainId: string; balanceFiat: string }) {
    return tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder()
          .with('chainId', args.chainId)
          .with('decimals', 6)
          .build(),
      )
      .with('balance', '1500000')
      .with('price', '2')
      .with('balanceFiat', args.balanceFiat)
      .build();
  }

  function app(args: { chainId: string; type: string; balanceFiat: string }) {
    const item = appPositionBuilder()
      .with('type', args.type)
      .with(
        'tokenInfo',
        tokenInfoBuilder()
          .with('chainId', args.chainId)
          .with('decimals', 18)
          .build(),
      )
      .with('balance', '2500000000000000000')
      .with('balanceFiat', args.balanceFiat)
      .build();
    return appBalanceBuilder()
      .with('groups', [appPositionGroupBuilder().with('items', [item]).build()])
      .build();
  }

  it('maps the tokens and positions of the chain to holdings', () => {
    const wallet = token({ chainId, balanceFiat: '3' });
    const type = faker.helpers.arrayElement(PositionTypes);
    const position = app({ chainId, type, balanceFiat: '-4.5' });

    const holdings = holdingsFromPortfolio({
      portfolio: { tokenBalances: [wallet], positionBalances: [position] },
      chainId,
    });

    expect(holdings).toStrictEqual([
      {
        chainId,
        tokenAddress: wallet.tokenInfo.address,
        fungibleId: wallet.tokenInfo.fungibleId,
        type: PositionType.wallet,
        protocol: null,
        symbol: wallet.tokenInfo.symbol,
        name: wallet.tokenInfo.name,
        quantity: '1.5',
        price: '2',
        value: '3',
      },
      {
        chainId,
        tokenAddress: position.groups[0].items[0].tokenInfo.address,
        fungibleId: position.groups[0].items[0].tokenInfo.fungibleId,
        type,
        protocol: position.appInfo.name,
        symbol: position.groups[0].items[0].tokenInfo.symbol,
        name: position.groups[0].items[0].tokenInfo.name,
        quantity: '2.5',
        price: null,
        value: '-4.5',
      },
    ]);
  });

  it('leaves out the rows of other chains of the same address', () => {
    const holdings = holdingsFromPortfolio({
      portfolio: {
        tokenBalances: [
          token({ chainId: otherChainId, balanceFiat: faker.finance.amount() }),
        ],
        positionBalances: [
          app({
            chainId: otherChainId,
            type: faker.helpers.arrayElement(PositionTypes),
            balanceFiat: faker.finance.amount(),
          }),
        ],
      },
      chainId,
    });

    expect(holdings).toStrictEqual([]);
  });

  it('keeps a row without a value with a null value', () => {
    const wallet = tokenBalanceBuilder()
      .with('tokenInfo', tokenInfoBuilder().with('chainId', chainId).build())
      .with('balance', '1')
      .with('price', undefined)
      .with('balanceFiat', undefined)
      .build();

    const [holding] = holdingsFromPortfolio({
      portfolio: { tokenBalances: [wallet], positionBalances: [] },
      chainId,
    });

    expect(holding.price).toBeNull();
    expect(holding.value).toBeNull();
  });

  it('stores a null fungible ID for a portfolio cached without one', () => {
    const wallet = tokenBalanceBuilder()
      .with(
        'tokenInfo',
        tokenInfoBuilder()
          .with('chainId', chainId)
          .with('fungibleId', undefined)
          .build(),
      )
      .build();

    const [holding] = holdingsFromPortfolio({
      portfolio: { tokenBalances: [wallet], positionBalances: [] },
      chainId,
    });

    expect(holding.fungibleId).toBeNull();
  });

  it('rejects a balance that is not an integer', () => {
    const wallet = tokenBalanceBuilder()
      .with('tokenInfo', tokenInfoBuilder().with('chainId', chainId).build())
      .with('balance', '1.5')
      .build();

    expect(() =>
      holdingsFromPortfolio({
        portfolio: { tokenBalances: [wallet], positionBalances: [] },
        chainId,
      }),
    ).toThrow(SyntaxError);
  });
});

describe('holdingsFromBalances', () => {
  const chain = chainBuilder().build();

  it('maps an ERC-20 balance with its price and value', () => {
    const balance = balanceBuilder()
      .with('token', balanceTokenBuilder().with('decimals', 2).build())
      .with('balance', '12345')
      .with('fiatConversion', '0.5')
      .with('fiatBalance', '61.725')
      .build();

    expect(holdingsFromBalances({ balances: [balance], chain })).toStrictEqual([
      {
        chainId: chain.chainId,
        tokenAddress: balance.tokenAddress,
        fungibleId: null,
        type: PositionType.wallet,
        protocol: null,
        symbol: balance.token?.symbol,
        name: balance.token?.name,
        quantity: '123.45',
        price: '0.5',
        value: '61.725',
      },
    ]);
  });

  it('names the native token after the chain currency', () => {
    const balance = balanceBuilder()
      .with('tokenAddress', null)
      .with('token', null)
      .with(
        'balance',
        (10n ** BigInt(chain.nativeCurrency.decimals)).toString(),
      )
      .build();

    expect(holdingsFromBalances({ balances: [balance], chain })).toStrictEqual([
      {
        chainId: chain.chainId,
        tokenAddress: null,
        fungibleId: null,
        type: PositionType.wallet,
        protocol: null,
        symbol: chain.nativeCurrency.symbol,
        name: chain.nativeCurrency.name,
        quantity: '1',
        price: null,
        value: null,
      },
    ]);
  });

  it('rejects a value that is not a decimal string', () => {
    const balance = balanceBuilder()
      .with('token', balanceTokenBuilder().with('decimals', 18).build())
      .with('balance', '1')
      .with('fiatBalance', '1e-7')
      .build();

    expect(() => holdingsFromBalances({ balances: [balance], chain })).toThrow(
      ZodError,
    );
  });
});
