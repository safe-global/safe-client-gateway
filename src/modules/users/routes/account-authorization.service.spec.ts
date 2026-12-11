// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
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

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(faker.date.recent());
    const config = new FakeConfigurationService();
    config.set('auth.accountAuthorizationTtlSeconds', ttlSeconds);
    config.set('auth.elevationWindowSeconds', elevationWindowSeconds);
    const challenges = new Map<string, Date>();
    target = new AccountAuthorizationService(config, {
      storeAccountAuthorization: (binding, expiresAt) => {
        challenges.set(binding, expiresAt);
        return Promise.resolve();
      },
      getAccountAuthorizationExpiration: (binding) =>
        Promise.resolve(challenges.get(binding)),
    });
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

  it('rejects approval signed by the wallet being added', async () => {
    const otherSigner = privateKeyToAccount(generatePrivateKey());
    action = {
      action: AccountAuthorizationAction.LinkWallet,
      walletAddress: otherSigner.address,
    };
    await approve(otherSigner);

    await expect(target.assertFresh(request, auth, action)).rejects.toThrow(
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
      target.assertFresh(request, auth, wrongWallet),
      target.assertFresh(request, auth, {
        action: AccountAuthorizationAction.DeleteAccount,
      }),
      target.assertFresh(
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
      target.assertFresh(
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
    await expect(target.assertFresh(request, auth, action)).resolves.toMatch(
      /^[a-f0-9]{64}$/,
    );
  });

  it('rejects an expired approval even if it is still stored', async () => {
    await approve();
    vi.setSystemTime(Date.now() + ttlSeconds * 1_000);

    await expect(target.assertFresh(request, auth, action)).rejects.toThrow(
      'account_authorization_required',
    );
  });

  it('checks OIDC freshness without relying on the Workspace step-up feature flag', async () => {
    const oidcAuth = new AuthPayload(oidcAuthPayloadDtoBuilder().build());
    const deletion = { action: AccountAuthorizationAction.DeleteAccount };

    await expect(
      target.assertFresh(request, oidcAuth, deletion),
    ).resolves.toBeUndefined();
    vi.setSystemTime(Date.now() + (elevationWindowSeconds + 1) * 1_000);
    await expect(
      target.assertFresh(request, oidcAuth, deletion),
    ).rejects.toThrow('elevation_required');
  });
});
