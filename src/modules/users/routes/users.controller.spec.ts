// SPDX-License-Identifier: FSL-1.1-MIT
import { checkGuardIsApplied } from '#/__tests__/util/check-guard';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { AccountAuthorizationRateLimitGuard } from '#/modules/users/routes/guards/account-authorization-rate-limit.guard';
import { AccountOriginGuard } from '#/modules/users/routes/guards/account-origin.guard';
import { UsersController } from '#/modules/users/routes/users.controller';

describe('UsersController', () => {
  it('should require authentication for every endpoint', () => {
    const { prototype } = UsersController;
    const handlers = Object.getOwnPropertyNames(prototype)
      .filter((name) => name !== 'constructor')
      .map((name) => Reflect.get(prototype, name));

    expect(handlers).toHaveLength(6);
    for (const fn of handlers) {
      checkGuardIsApplied(AuthGuard, fn);
    }
  });

  it('should check the origin of every account write', () => {
    const { prototype } = UsersController;
    const writes = [
      prototype.delete,
      prototype.issueAuthorizationChallenge,
      prototype.createWithWallet,
      prototype.addWalletToUser,
      prototype.deleteWalletFromUser,
    ];

    for (const fn of writes) {
      checkGuardIsApplied(AccountOriginGuard, fn);
    }
  });

  it('should rate limit authorization challenges', () => {
    checkGuardIsApplied(
      AccountAuthorizationRateLimitGuard,
      UsersController.prototype.issueAuthorizationChallenge,
    );
  });
});
