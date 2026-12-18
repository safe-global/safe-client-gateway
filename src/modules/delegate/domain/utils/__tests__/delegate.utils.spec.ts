// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { type Address, getAddress } from 'viem';
import { delegateBuilder } from '#/modules/delegate/domain/entities/__tests__/delegate.builder';
import { isDelegatedByOwner } from '#/modules/delegate/domain/utils/delegate.utils';

describe('isDelegatedByOwner', () => {
  function addresses(count: number): Array<Address> {
    return Array.from({ length: count }, () =>
      getAddress(faker.finance.ethereumAddress()),
    );
  }

  it('should accept a registration granted by an owner', () => {
    const owners = addresses(faker.number.int({ min: 1, max: 5 }));
    const delegate = delegateBuilder()
      .with('delegator', faker.helpers.arrayElement(owners))
      .build();

    expect(isDelegatedByOwner(delegate, owners)).toBe(true);
  });

  it('should reject a registration granted by an address that is not an owner', () => {
    const owners = addresses(faker.number.int({ min: 1, max: 5 }));
    const delegate = delegateBuilder().build();

    expect(isDelegatedByOwner(delegate, owners)).toBe(false);
  });

  it('should reject every registration of a Safe without owners', () => {
    const delegate = delegateBuilder().build();

    expect(isDelegatedByOwner(delegate, [])).toBe(false);
  });

  it('should compare the delegator and the owners regardless of address case', () => {
    const [owner] = addresses(1);
    // Lowercase is not the checksummed form, cast as the schema would not emit it.
    const lowercaseOwner = owner.toLowerCase() as Address;

    expect(
      isDelegatedByOwner(delegateBuilder().with('delegator', owner).build(), [
        lowercaseOwner,
      ]),
    ).toBe(true);
    expect(
      isDelegatedByOwner(
        delegateBuilder().with('delegator', lowercaseOwner).build(),
        [owner],
      ),
    ).toBe(true);
  });
});
