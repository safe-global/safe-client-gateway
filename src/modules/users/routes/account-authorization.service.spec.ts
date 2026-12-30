// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { Mock } from 'vitest';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import {
  oidcAuthPayloadDtoBuilder,
  siweAuthPayloadDtoBuilder,
} from '#/modules/auth/domain/entities/__tests__/auth-payload-dto.entity.builder';
import { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import { ACCESS_TOKEN_COOKIE_NAME } from '#/modules/auth/utils/auth-cookie.utils';
import { AccountAuthorizationService } from '#/modules/users/routes/account-authorization.service';
import {
  AccountAuthorizationAction,
  AccountAuthorizationHeader,
  type AccountAuthorizationRequest,
} from '#/modules/users/routes/entities/account-authorization.entity';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

describe('AccountAuthorizationService', () => {
  const ttlSeconds = 120;
  const elevationWindowSeconds = 300;
  let target: AccountAuthorizationService;
  let signer: ReturnType<typeof privateKeyToAccount>;
  let auth: AuthPayload;
  let request: Pick<HttpRequest, 'headers' | 'cookies'>;
  let action: AccountAuthorizationRequest;
  let deleteExpiredAccountAuthorizations: Mock<() => Promise<void>>;

  function createTarget(args: { isMfaStepUpEnabled: boolean }): void {
    const config = new FakeConfigurationService();
    config.set('auth.accountAuthorizationTtlSeconds', ttlSeconds);
    config.set('auth.elevationWindowSeconds', elevationWindowSeconds);
    config.set('features.mfaStepUp', args.isMfaStepUpEnabled);
    const challenges = new Map<string, Date>();
    deleteExpiredAccountAuthorizations = vi.fn(() => Promise.resolve());
    target = new AccountAuthorizationService(config, {
      deleteExpiredAccountAuthorizations,
      storeAccountAuthorization: (binding, expiresAt) => {
        challenges.set(binding, expiresAt);
        return Promise.resolve();
      },
      getAccountAuthorizationExpiration: (binding) =>
        Promise.resolve(challenges.get(binding)),
    });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(faker.date.recent());
    createTarget({ isMfaStepUpEnabled: true });
    signer = privateKeyToAccount(generatePrivateKey());
    auth = new AuthPayload(
      siweAuthPayloadDtoBuilder()
        .with('signer_address', signer.address)
        .build(),
    );
    request = {
      headers: { origin: faker.internet.url({ appendSlash: false }) },
      cookies: { [ACCESS_TOKEN_COOKIE_NAME]: faker.string.alphanumeric(24) },
    };
    action = {
      action: AccountAuthorizationAction.LinkWallet,
      walletAddress: getAddress(faker.finance.ethereumAddress()),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function approve(approver = signer): Promise<void> {
    const challenge = await target.issue(request, auth, action);
    request.headers[AccountAuthorizationHeader.Challenge.toLowerCase()] =
      challenge.challengeId;
    request.headers[AccountAuthorizationHeader.Signature.toLowerCase()] =
      await approver.signMessage({ message: challenge.message });
  }

  it('deletes expired challenges when issuing one', async () => {
    await target.issue(request, auth, action);

    expect(deleteExpiredAccountAuthorizations).toHaveBeenCalledOnce();
  });

  it('rejects approval signed by the wallet being added', async () => {
    const otherSigner = privateKeyToAccount(generatePrivateKey());
    action = {
      action: AccountAuthorizationAction.LinkWallet,
      walletAddress: otherSigner.address,
    };
    await approve(otherSigner);

    await expect(target.authorize(request, auth, action)).rejects.toThrow(
      'account_authorization_required',
    );
  });

  it('binds the approval to the wallet, action, origin, and session', async () => {
    await approve();
    const wrongWallet: AccountAuthorizationRequest = {
      action: AccountAuthorizationAction.LinkWallet,
      walletAddress: getAddress(faker.finance.ethereumAddress()),
    };
    const uses = [
      target.authorize(request, auth, wrongWallet),
      target.authorize(request, auth, {
        action: AccountAuthorizationAction.DeleteAccount,
      }),
      target.authorize(
        {
          ...request,
          headers: {
            ...request.headers,
            origin: faker.internet.url({ appendSlash: false }),
          },
        },
        auth,
        action,
      ),
      target.authorize(
        {
          ...request,
          cookies: {
            [ACCESS_TOKEN_COOKIE_NAME]: faker.string.alphanumeric(24),
          },
        },
        auth,
        action,
      ),
    ];
    expect(await Promise.allSettled(uses)).toEqual(
      uses.map(() => ({
        status: 'rejected',
        reason: expect.objectContaining({
          message: 'account_authorization_required',
        }),
      })),
    );
    await expect(
      target.authorize(request, auth, action),
    ).resolves.toStrictEqual({
      method: 'siwe',
      binding: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('rejects an expired approval even if it is still stored', async () => {
    await approve();
    vi.setSystemTime(Date.now() + ttlSeconds * 1_000);

    await expect(target.authorize(request, auth, action)).rejects.toThrow(
      'account_authorization_required',
    );
  });

  it('requires fresh OIDC MFA when step-up is enabled', async () => {
    const oidcAuth = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
    const deletion = { action: AccountAuthorizationAction.DeleteAccount };

    await expect(
      target.authorize(request, oidcAuth, deletion),
    ).resolves.toStrictEqual({ method: 'oidc' });
    vi.setSystemTime(Date.now() + (elevationWindowSeconds + 1) * 1_000);
    await expect(target.authorize(request, oidcAuth, deletion)).rejects.toThrow(
      'elevation_required',
    );
  });

  it('accepts a lapsed OIDC MFA window when step-up is disabled', async () => {
    createTarget({ isMfaStepUpEnabled: false });
    const oidcAuth = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
    vi.setSystemTime(Date.now() + (elevationWindowSeconds + 1) * 1_000);

    await expect(
      target.authorize(request, oidcAuth, {
        action: AccountAuthorizationAction.DeleteAccount,
      }),
    ).resolves.toStrictEqual({ method: 'oidc' });
  });

  it('requires a SIWE session to issue a challenge', async () => {
    const oidcAuth = new AuthPayload(oidcAuthPayloadDtoBuilder().build());

    await expect(target.issue(request, oidcAuth, action)).rejects.toThrow(
      'siwe_session_required',
    );
  });
});
