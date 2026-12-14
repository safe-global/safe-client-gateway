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
    it('should keep the first entry of an email listed twice', () => {
      const first = emailInviteUserDtoBuilder().build();
      const second = emailInviteUserDtoBuilder()
        .with('email', first.email)
        .build();

      expect(uniqueInvitees([first, second])).toEqual([first]);
    });

    it('should keep the first entry of a wallet address listed twice', () => {
      const first = walletInviteUserDtoBuilder().build();
      const second = walletInviteUserDtoBuilder()
        .with('address', first.address)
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
