// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { Builder, type IBuilder } from '#/__tests__/builder';
import {
  type FetchedMonthEndSafe,
  MONTH_END_PAYLOAD_VERSION,
  type MonthEndBalance,
  MonthEndBalanceSource,
  MonthEndBalanceState,
  MonthEndFetchError,
  type MonthEndHolding,
  type MonthEndSafeIdentity,
  MonthEndSafeSource,
  MonthEndSafeStatus,
  type UnavailableMonthEndSafe,
} from '#/modules/month-end-balances/domain/entities/month-end-balance.entity';
import { getPeriodEndBefore } from '#/modules/month-end-balances/domain/helpers/period-end.helpers';
import { PositionType } from '#/modules/positions/domain/entities/position-type.entity';

function fakeDecimal(): string {
  return faker.finance.amount({ min: 0, max: 1_000_000, dec: 6 });
}

export function monthEndSafeIdentityBuilder(): IBuilder<MonthEndSafeIdentity> {
  return new Builder<MonthEndSafeIdentity>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('address', getAddress(faker.finance.ethereumAddress()))
    .with('name', faker.helpers.arrayElement([faker.word.noun(), null]));
}

export function monthEndHoldingBuilder(): IBuilder<MonthEndHolding> {
  return new Builder<MonthEndHolding>()
    .with('chainId', faker.string.numeric({ length: { min: 1, max: 6 } }))
    .with('tokenAddress', getAddress(faker.finance.ethereumAddress()))
    .with('fungibleId', faker.finance.ethereumAddress().toLowerCase())
    .with('type', PositionType.wallet)
    .with('protocol', null)
    .with('symbol', faker.finance.currencyCode())
    .with('name', faker.finance.currencyName())
    .with('quantity', fakeDecimal())
    .with('price', fakeDecimal())
    .with('value', fakeDecimal());
}

export function fetchedMonthEndSafeBuilder(): IBuilder<FetchedMonthEndSafe> {
  const identity = monthEndSafeIdentityBuilder().build();
  return new Builder<FetchedMonthEndSafe>()
    .with('chainId', identity.chainId)
    .with('address', identity.address)
    .with('name', identity.name)
    .with('status', MonthEndSafeStatus.Fetched)
    .with(
      'source',
      faker.helpers.arrayElement(Object.values(MonthEndSafeSource)),
    )
    .with('fetchedAt', faker.date.recent().toISOString())
    .with('total', fakeDecimal())
    .with('holdings', [monthEndHoldingBuilder().build()]);
}

export function unavailableMonthEndSafeBuilder(): IBuilder<UnavailableMonthEndSafe> {
  const identity = monthEndSafeIdentityBuilder().build();
  return new Builder<UnavailableMonthEndSafe>()
    .with('chainId', identity.chainId)
    .with('address', identity.address)
    .with('name', identity.name)
    .with('status', MonthEndSafeStatus.Unavailable)
    .with(
      'error',
      faker.helpers.arrayElement(Object.values(MonthEndFetchError)),
    )
    .with('attemptedAt', faker.date.recent().toISOString());
}

/** An open row whose Safes are all pending; override the payload for others. */
export function monthEndBalanceBuilder(): IBuilder<MonthEndBalance> {
  const safes = faker.helpers.multiple(
    () => ({
      ...monthEndSafeIdentityBuilder().build(),
      status: MonthEndSafeStatus.Pending,
    }),
    { count: { min: 1, max: 3 } },
  );
  return new Builder<MonthEndBalance>()
    .with('id', faker.number.int({ min: 1 }))
    .with('spaceId', faker.number.int({ min: 1 }))
    .with('periodEnd', getPeriodEndBefore(faker.date.past()))
    .with('state', MonthEndBalanceState.InProgress)
    .with('fiatCode', faker.finance.currencyCode())
    .with('source', MonthEndBalanceSource.Zerion)
    .with('capturedAt', faker.date.recent())
    .with('closedAt', null)
    .with('schemaVersion', MONTH_END_PAYLOAD_VERSION)
    .with('createdAt', faker.date.recent())
    .with('updatedAt', faker.date.recent())
    .with('payload', { total: null, safeCount: safes.length, safes });
}
