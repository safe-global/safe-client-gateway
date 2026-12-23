// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { HttpStatus, type PipeTransform } from '@nestjs/common';
import { getAddress } from 'viem';
import { checkGuardIsApplied } from '#/__tests__/util/check-guard';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import { AccountAuthorizationAction } from '#/modules/users/routes/entities/account-authorization.entity';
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

  describe('authorization challenge body', () => {
    /** Nest's route-arguments metadata key as a literal, like `check-guard.ts` uses. */
    const ROUTE_ARGS_METADATA = '__routeArguments__';

    const bodyPipes = (): Array<PipeTransform> => {
      const args: Record<string, { pipes?: Array<PipeTransform> }> =
        Reflect.getMetadata(
          ROUTE_ARGS_METADATA,
          UsersController,
          'issueAuthorizationChallenge',
        );
      return Object.values(args).flatMap((arg) => arg.pipes ?? []);
    };

    const validate = (body: unknown): unknown =>
      bodyPipes().reduce(
        (value, pipe) => pipe.transform(value, { type: 'body' }),
        body,
      );

    it.each([
      AccountAuthorizationAction.LinkWallet,
      AccountAuthorizationAction.RemoveWallet,
    ])('accepts %s with a wallet address', (action) => {
      const body = {
        action,
        walletAddress: getAddress(faker.finance.ethereumAddress()),
      };

      expect(validate(body)).toEqual(body);
    });

    it.each([
      ['link-wallet without a wallet', { action: 'link-wallet' }],
      ['remove-wallet without a wallet', { action: 'remove-wallet' }],
      [
        'an invalid wallet address',
        { action: 'link-wallet', walletAddress: faker.string.alpha(10) },
      ],
      ['an unknown action', { action: faker.string.alpha(10) }],
    ])('rejects %s with 422', (_, body) => {
      expect(() => validate(body)).toThrow(
        expect.objectContaining({ code: HttpStatus.UNPROCESSABLE_ENTITY }),
      );
    });
  });
});
