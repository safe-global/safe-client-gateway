// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  emailInviteUserDtoBuilder,
  walletInviteUserDtoBuilder,
} from '#/modules/spaces/routes/members/entities/__tests__/invite-user.dto.builder';
import { TooManyInvitesError } from '#/modules/users/domain/members/errors/too-many-invites.error';
import {
  assertWithinInviteLimit,
  uniqueInvitees,
} from '#/modules/users/domain/members/invite-limit.rules';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';
import { EmailAddressSchema } from '#/validation/entities/schemas/email-address.schema';

describe('invite limit rules', () => {
  describe('assertWithinInviteLimit', () => {
    it('should allow a batch up to the limit', () => {
      const maxInvites = faker.number.int({ min: 1, max: 50 });

      expect(() =>
        assertWithinInviteLimit({ inviteCount: maxInvites, maxInvites }),
      ).not.toThrow();
    });

    it('should reject a batch over the limit', () => {
      const maxInvites = faker.number.int({ min: 1, max: 50 });

      expect(() =>
        assertWithinInviteLimit({ inviteCount: maxInvites + 1, maxInvites }),
      ).toThrow(TooManyInvitesError);
    });
  });

  describe('uniqueInvitees', () => {
    it('should keep the first entry of an email listed twice, in any case', () => {
      const first = emailInviteUserDtoBuilder().build();
      const second = emailInviteUserDtoBuilder()
        .with('email', EmailAddressSchema.parse(first.email.toUpperCase()))
        .build();

      expect(uniqueInvitees([first, second])).toEqual([first]);
    });

    it('should keep the first entry of a wallet address listed twice, in any case', () => {
      const first = walletInviteUserDtoBuilder().build();
      const second = walletInviteUserDtoBuilder()
        .with('address', AddressSchema.parse(first.address.toLowerCase()))
        .build();

      expect(uniqueInvitees([first, second])).toEqual([first]);
    });

    it('should keep distinct invitees in their order', () => {
      const invites = [
        emailInviteUserDtoBuilder().build(),
        walletInviteUserDtoBuilder().build(),
        emailInviteUserDtoBuilder().build(),
      ];

      expect(uniqueInvitees(invites)).toEqual(invites);
    });
  });
});
