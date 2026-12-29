// SPDX-License-Identifier: FSL-1.1-MIT

import { faker } from '@faker-js/faker';
import { HttpStatus } from '@nestjs/common';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  buildAuth0LogoutBaseUrl,
  getRedirectConfig,
  type RedirectConfig,
  resolveAndValidateRedirectUrl,
} from '#/modules/auth/utils/auth-redirect.helper';

const nonDefaultPort = (): number =>
  faker.number.int({ min: 1024, max: 65535 });

describe('Auth-redirect helper functions', () => {
  describe('buildAuth0LogoutBaseUrl', () => {
    it('should return a logout URL when domain and clientId are set', () => {
      const domain = faker.internet.domainName();
      const clientId = faker.string.uuid();
      const config = new FakeConfigurationService();
      config.set('auth.auth0.domain', domain);
      config.set('auth.auth0.clientId', clientId);

      const result = buildAuth0LogoutBaseUrl(config);

      expect(result).toBe(`https://${domain}/v2/logout?client_id=${clientId}`);
    });

    it('should return null when domain is missing', () => {
      const config = new FakeConfigurationService();
      config.set('auth.auth0.clientId', faker.string.uuid());

      expect(buildAuth0LogoutBaseUrl(config)).toBeNull();
    });

    it('should return null when clientId is missing', () => {
      const config = new FakeConfigurationService();
      config.set('auth.auth0.domain', faker.internet.domainName());

      expect(buildAuth0LogoutBaseUrl(config)).toBeNull();
    });

    it('should return null when clientId is empty', () => {
      const config = new FakeConfigurationService();
      config.set('auth.auth0.domain', faker.internet.domainName());
      config.set('auth.auth0.clientId', '');

      expect(buildAuth0LogoutBaseUrl(config)).toBeNull();
    });

    it('should return null when clientId is whitespace-only', () => {
      const config = new FakeConfigurationService();
      config.set('auth.auth0.domain', faker.internet.domainName());
      config.set('auth.auth0.clientId', '   ');

      expect(buildAuth0LogoutBaseUrl(config)).toBeNull();
    });

    it('should trim whitespace from clientId', () => {
      const domain = faker.internet.domainName();
      const clientId = faker.string.uuid();
      const config = new FakeConfigurationService();
      config.set('auth.auth0.domain', domain);
      config.set('auth.auth0.clientId', `  ${clientId}  `);

      const result = buildAuth0LogoutBaseUrl(config);

      expect(result).toBe(`https://${domain}/v2/logout?client_id=${clientId}`);
    });
  });

  describe('getRedirectConfig', () => {
    it('should read redirect config from configuration service', () => {
      const postLoginRedirectUri = faker.internet.url();
      const allowedRedirectDomain = faker.internet.domainName();
      const config = new FakeConfigurationService();
      config.set('auth.postLoginRedirectUri', postLoginRedirectUri);
      config.set('auth.allowedRedirectDomain', allowedRedirectDomain);
      config.set('application.isProduction', false);

      const result = getRedirectConfig(config);

      expect(result).toEqual({
        postLoginRedirectUri,
        allowedRedirectDomain,
        isProduction: false,
      });
    });

    it('should throw when postLoginRedirectUri is missing', () => {
      const config = new FakeConfigurationService();
      config.set('application.isProduction', false);

      expect(() => getRedirectConfig(config)).toThrow();
    });
  });

  describe('resolveAndValidateRedirectUrl', () => {
    describe('production (same-origin check)', () => {
      let postLoginRedirectUri: string;
      let config: RedirectConfig;

      beforeEach(() => {
        postLoginRedirectUri = faker.internet.url({ appendSlash: false });
        config = {
          postLoginRedirectUri,
          isProduction: true,
        };
      });

      it('should return postLoginRedirectUri when no redirect given', () => {
        expect(resolveAndValidateRedirectUrl(config)).toBe(
          postLoginRedirectUri,
        );
        expect(resolveAndValidateRedirectUrl(config, undefined)).toBe(
          postLoginRedirectUri,
        );
      });

      it('should accept same-origin absolute URL', () => {
        const path = `/${faker.word.noun()}`;
        const url = `${postLoginRedirectUri}${path}`;

        expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
      });

      it('should accept relative path', () => {
        const path = `/${faker.word.noun()}`;

        expect(resolveAndValidateRedirectUrl(config, path)).toBe(
          `${postLoginRedirectUri}${path}`,
        );
      });

      it.each([
        { reason: 'the origin is prepended', path: () => 'a'.repeat(2047) },
        { reason: 'it is percent-encoded', path: () => 'é'.repeat(1000) },
      ])('should reject a path that is too long once $reason', ({ path }) => {
        expect(() =>
          resolveAndValidateRedirectUrl(config, `/${path()}`),
        ).toThrow(
          new HttpExceptionNoLog(
            'Redirect URL exceeds max length',
            HttpStatus.BAD_REQUEST,
            'Bad Request',
          ),
        );
      });

      it('should accept a URL of exactly the maximum length', () => {
        const { origin } = new URL(config.postLoginRedirectUri);
        const url = `${origin}/`.padEnd(2048, 'a');

        expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
      });

      it('should reject cross-origin URL', () => {
        const evilUrl = faker.internet.url({ appendSlash: false });

        expect(() => resolveAndValidateRedirectUrl(config, evilUrl)).toThrow(
          HttpExceptionNoLog,
        );
      });

      it('should answer a rejected URL with a 400 and the Bad Request body', () => {
        const evilUrl = faker.internet.url({ appendSlash: false });

        expect(() => resolveAndValidateRedirectUrl(config, evilUrl)).toThrow(
          expect.objectContaining({
            status: 400,
            response: {
              statusCode: 400,
              error: 'Bad Request',
              message:
                'Invalid redirect URL: must be properly formed and on an allowed domain',
            },
          }),
        );
      });

      it('should reject different subdomain in production', () => {
        const origin = new URL(postLoginRedirectUri);
        const subdomainUrl = `${origin.protocol}//other.${origin.host}/foo`;

        expect(() =>
          resolveAndValidateRedirectUrl(config, subdomainUrl),
        ).toThrow(HttpExceptionNoLog);
      });
    });

    describe.each([
      {
        mode: 'production',
        buildConfig: (domain: string): RedirectConfig => ({
          postLoginRedirectUri: `https://app.${domain}`,
          allowedRedirectDomain: domain,
          isProduction: true,
        }),
      },
      {
        mode: 'non-production without allowedRedirectDomain',
        buildConfig: (domain: string): RedirectConfig => ({
          postLoginRedirectUri: `https://app.${domain}`,
          isProduction: false,
        }),
      },
      {
        mode: 'non-production with allowedRedirectDomain',
        buildConfig: (domain: string): RedirectConfig => ({
          postLoginRedirectUri: `https://app.${domain}`,
          allowedRedirectDomain: domain,
          isProduction: false,
        }),
      },
    ])('in $mode', ({ buildConfig }) => {
      let host: string;
      let config: RedirectConfig;

      beforeEach(() => {
        const domain = faker.internet.domainName();
        host = `app.${domain}`;
        config = buildConfig(domain);
      });

      it('should accept an absolute URL on the post-login origin', () => {
        const url = `https://${host}/${faker.word.noun()}`;

        expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
      });

      it('should accept the default port written explicitly', () => {
        const path = `/${faker.word.noun()}`;

        expect(
          resolveAndValidateRedirectUrl(config, `https://${host}:443${path}`),
        ).toBe(`https://${host}${path}`);
      });

      it.each([
        {
          reason: 'username and password',
          url: (allowedHost: string): string =>
            `https://${faker.internet.username()}:${faker.internet.password()}@${allowedHost}/`,
        },
        {
          reason: 'username only',
          url: (allowedHost: string): string =>
            `https://${faker.internet.domainName()}@${allowedHost}/`,
        },
        {
          reason: 'password only',
          url: (allowedHost: string): string =>
            `https://:${faker.internet.password()}@${allowedHost}/`,
        },
        {
          reason: 'backslash in the path',
          url: (allowedHost: string): string =>
            `https://${allowedHost}\\${faker.internet.domainName()}`,
        },
        {
          reason: 'backslashes instead of slashes',
          url: (allowedHost: string): string => `https:\\\\${allowedHost}/`,
        },
        {
          reason: 'relative path starting with a backslash',
          url: (): string => `/\\${faker.internet.domainName()}`,
        },
        {
          reason: 'leading whitespace',
          url: (allowedHost: string): string => ` https://${allowedHost}/`,
        },
        {
          reason: 'leading control character',
          url: (allowedHost: string): string => `\u0001https://${allowedHost}/`,
        },
        {
          reason: 'control character inside the path',
          url: (allowedHost: string): string =>
            `https://${allowedHost}/${faker.word.noun()}\u007f`,
        },
        {
          reason: 'tab after the host',
          url: (allowedHost: string): string => `https://${allowedHost}\t/`,
        },
        {
          reason: 'newline inside the path',
          url: (allowedHost: string): string =>
            `https://${allowedHost}/${faker.word.noun()}\n${faker.word.noun()}`,
        },
        {
          reason: 'non-HTTP(S) scheme',
          url: (allowedHost: string): string => `ftp://${allowedHost}/`,
        },
        {
          reason: 'opaque scheme',
          url: (): string => `data:text/plain,${faker.word.noun()}`,
        },
        {
          reason: 'protocol-relative URL to another host',
          url: (): string => `//${faker.internet.domainName()}/`,
        },
        {
          reason: 'plain HTTP on the post-login host',
          url: (allowedHost: string): string => `http://${allowedHost}/`,
        },
        {
          reason: 'non-default port on the post-login host',
          url: (allowedHost: string): string =>
            `https://${allowedHost}:${faker.number.int({ min: 1024, max: 65535 })}/`,
        },
        {
          reason: 'malformed URL',
          url: (): string => `https://${faker.word.noun()}:port/`,
        },
      ])('should reject $reason', ({ url }) => {
        expect(() => resolveAndValidateRedirectUrl(config, url(host))).toThrow(
          HttpExceptionNoLog,
        );
      });
    });

    describe('non-production with allowedRedirectDomain', () => {
      let allowedDomain: string;
      let config: RedirectConfig;

      beforeEach(() => {
        allowedDomain = faker.internet.domainName();
        config = {
          postLoginRedirectUri: `https://app.${allowedDomain}`,
          allowedRedirectDomain: allowedDomain,
          isProduction: false,
        };
      });

      it('should accept subdomain of allowed domain', () => {
        const subdomain = faker.internet.domainWord();
        const path = `/${faker.word.noun()}`;
        const url = `https://${subdomain}.${allowedDomain}${path}`;

        expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
      });

      it('should accept exact match of allowed domain', () => {
        const path = `/${faker.word.noun()}`;
        const url = `https://${allowedDomain}${path}`;

        expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
      });

      it.each([
        {
          reason: 'non-HTTPS',
          url: (): string => `http://app.${allowedDomain}`,
        },
        {
          reason: 'URL with userinfo',
          url: (): string =>
            `https://${faker.internet.domainName()}@${allowedDomain}`,
        },
        {
          reason: 'URL with port',
          url: (): string => `https://app.${allowedDomain}:${nonDefaultPort()}`,
        },
      ])('should reject $reason', ({ url }) => {
        expect(() => resolveAndValidateRedirectUrl(config, url())).toThrow(
          HttpExceptionNoLog,
        );
      });

      it('should reject different domain', () => {
        expect(() =>
          resolveAndValidateRedirectUrl(config, faker.internet.url()),
        ).toThrow(HttpExceptionNoLog);
      });

      describe('loopback exception', () => {
        it.each([
          { host: 'localhost' },
          { host: '127.0.0.1' },
          { host: '[::1]' },
        ])('should accept http://$host with any port', ({ host }) => {
          const url = `http://${host}:${nonDefaultPort()}/${faker.word.noun()}`;

          expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
        });

        it('should accept loopback without a port', () => {
          const url = `http://localhost/${faker.word.noun()}`;

          expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
        });

        it('should accept https loopback', () => {
          const url = `https://localhost:${nonDefaultPort()}/${faker.word.noun()}`;

          expect(resolveAndValidateRedirectUrl(config, url)).toBe(url);
        });

        it.each([
          {
            reason: 'lookalike hostname suffixed with allowed name',
            url: (): string =>
              `http://localhost.${faker.internet.domainName()}:3000`,
          },
          {
            reason: 'lookalike hostname prefixed with loopback IP',
            url: (): string =>
              `http://127.0.0.1.${faker.internet.domainName()}`,
          },
          {
            reason: 'loopback URL with userinfo',
            url: (): string => `http://user:pass@localhost:3000`,
          },
          {
            reason: 'non-HTTP scheme on loopback',
            url: (): string => `ftp://localhost:3000`,
          },
        ])('should reject $reason', ({ url }) => {
          expect(() => resolveAndValidateRedirectUrl(config, url())).toThrow(
            HttpExceptionNoLog,
          );
        });

        it('should reject loopback in production', () => {
          const prodConfig: RedirectConfig = {
            postLoginRedirectUri: config.postLoginRedirectUri,
            allowedRedirectDomain: allowedDomain,
            isProduction: true,
          };

          expect(() =>
            resolveAndValidateRedirectUrl(
              prodConfig,
              `http://localhost:${faker.internet.port()}`,
            ),
          ).toThrow(HttpExceptionNoLog);
        });
      });
    });
  });
});
