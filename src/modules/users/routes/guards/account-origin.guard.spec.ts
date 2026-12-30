// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type { ExecutionContext } from '@nestjs/common';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { AccountOriginGuard } from '#/modules/users/routes/guards/account-origin.guard';

describe('AccountOriginGuard', () => {
  const buildContext = (origin?: string): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ headers: { origin } }),
      }),
    }) as unknown as ExecutionContext;

  const createGuard = (args: {
    accountMutationOrigins?: Array<string>;
    postLoginRedirectUri: string;
  }): AccountOriginGuard => {
    const configurationService = new FakeConfigurationService();
    configurationService.set(
      'auth.accountMutationOrigins',
      args.accountMutationOrigins,
    );
    configurationService.set(
      'auth.postLoginRedirectUri',
      args.postLoginRedirectUri,
    );
    return new AccountOriginGuard(configurationService);
  };

  it('allows only the configured origins', () => {
    const allowed = faker.internet.url({ appendSlash: false });
    const target = createGuard({
      accountMutationOrigins: [allowed],
      postLoginRedirectUri: faker.internet.url(),
    });

    expect(target.canActivate(buildContext(allowed))).toBe(true);
    expect(() =>
      target.canActivate(
        buildContext(faker.internet.url({ appendSlash: false })),
      ),
    ).toThrow('untrusted_origin');
  });

  it('falls back to the origin of the post-login redirect URI', () => {
    const origin = faker.internet.url({ appendSlash: false });
    const target = createGuard({
      postLoginRedirectUri: `${origin}/${faker.word.noun()}?${faker.word.noun()}=1`,
    });

    expect(target.canActivate(buildContext(origin))).toBe(true);
    expect(() =>
      target.canActivate(
        buildContext(faker.internet.url({ appendSlash: false })),
      ),
    ).toThrow('untrusted_origin');
  });

  it('allows no origin when the redirect URI is not http(s)', () => {
    const target = createGuard({
      postLoginRedirectUri: `${faker.word.noun()}://${faker.internet.domainName()}`,
    });

    expect(() =>
      target.canActivate(
        buildContext(faker.internet.url({ appendSlash: false })),
      ),
    ).toThrow('untrusted_origin');
  });

  it.each([
    ['missing', (): string | undefined => undefined],
    ['null', (): string => 'null'],
    [
      'with a path',
      (allowed: string): string => `${allowed}/${faker.word.noun()}`,
    ],
    ['with a suffix', (allowed: string): string => `${allowed}.example`],
    ['with another port', (allowed: string): string => `${allowed}:8443`],
    ['comma-joined', (allowed: string): string => `${allowed}, ${allowed}`],
  ])('rejects an origin that is %s', (_, toOrigin) => {
    const allowed = faker.internet.url({ appendSlash: false });
    const target = createGuard({
      accountMutationOrigins: [allowed],
      postLoginRedirectUri: faker.internet.url(),
    });

    expect(() => target.canActivate(buildContext(toOrigin(allowed)))).toThrow(
      'untrusted_origin',
    );
  });

  it('ignores the redirect URI origin when origins are configured', () => {
    const redirectOrigin = faker.internet.url({ appendSlash: false });
    const target = createGuard({
      accountMutationOrigins: [faker.internet.url({ appendSlash: false })],
      postLoginRedirectUri: `${redirectOrigin}/${faker.word.noun()}`,
    });

    expect(() => target.canActivate(buildContext(redirectOrigin))).toThrow(
      'untrusted_origin',
    );
  });
});
