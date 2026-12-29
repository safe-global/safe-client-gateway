// SPDX-License-Identifier: FSL-1.1-MIT
import { HttpStatus } from '@nestjs/common';
import type { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import {
  REDIRECT_URL_MAX_LENGTH,
  REDIRECT_URL_TOO_LONG_MESSAGE,
} from '#/validation/entities/schemas/redirect-url.schema';

const AUTH0_LOGOUT_PATH = '/v2/logout';
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const REDIRECT_PROTOCOLS = new Set(['http:', 'https:']);
// The URL parser turns backslashes into slashes, trims control characters and spaces at the ends, and drops tabs and newlines.
const AMBIGUOUS_URL_CHARACTERS = /[\\\s\p{Cc}]/u;
/**
 * Builds the Auth0 {@link https://auth0.com/docs/api/authentication/logout/auth-0-logout}
 * base URL from {@link IConfigurationService}.
 *
 * Reads `AUTH0_DOMAIN` and `AUTH0_CLIENT_ID`. Returns `null` when either value
 * is missing, empty, or the domain cannot be parsed into a valid HTTPS origin.
 *
 * The returned URL already contains the `client_id` query parameter; callers
 * only need to append `returnTo` before redirecting.
 *
 * @param configurationService - Application configuration service.
 * @returns The fully-qualified Auth0 logout base URL, or `null` if Auth0 is
 *   not configured.
 */
export function buildAuth0LogoutBaseUrl(
  configurationService: IConfigurationService,
): string | null {
  const key = 'auth.auth0';
  const domain = configurationService.get<string>(`${key}.domain`);
  const clientId = configurationService.get<string>(`${key}.clientId`);

  if (!(domain && clientId?.trim())) {
    return null;
  }

  try {
    const url = new URL(AUTH0_LOGOUT_PATH, `https://${domain}`);
    url.searchParams.set('client_id', clientId.trim());
    return url.toString();
  } catch {
    return null;
  }
}

export type RedirectConfig = {
  postLoginRedirectUri: string;
  allowedRedirectDomain?: string;
  isProduction: boolean;
};

/**
 * Reads redirect-related configuration values once and returns a
 * {@link RedirectConfig} snapshot. Call this in the service constructor
 * and pass the result to {@link resolveAndValidateRedirectUrl} on each
 * request — avoids re-reading config on every call.
 *
 * @param configurationService - Application configuration service.
 * @returns A frozen snapshot of the redirect-related config values.
 * @throws If `auth.postLoginRedirectUri` or `application.isProduction` are
 *   not set.
 */
export function getRedirectConfig(
  configurationService: IConfigurationService,
): RedirectConfig {
  return {
    postLoginRedirectUri: configurationService.getOrThrow<string>(
      'auth.postLoginRedirectUri',
    ),
    allowedRedirectDomain: configurationService.get<string>(
      'auth.allowedRedirectDomain',
    ),
    isProduction: configurationService.getOrThrow<boolean>(
      'application.isProduction',
    ),
  };
}

/**
 * Resolves and validates a caller-supplied redirect URL against the
 * pre-loaded {@link RedirectConfig}.
 *
 * - When {@link redirectUrl} is `undefined`, returns
 *   {@link RedirectConfig.postLoginRedirectUri} as-is.
 * - Otherwise, rejects {@link redirectUrl} if it contains a backslash, a
 *   control character or whitespace, resolves it against the post-login
 *   URI (supporting both absolute and relative paths) and validates the
 *   result via {@link isAllowedRedirectUrl}.
 * - The length limit applies to the result: resolving a relative path and
 *   percent-encoding both make the URL longer.
 *
 * @param config - Pre-loaded redirect configuration (from {@link getRedirectConfig}).
 * @param redirectUrl - Optional redirect URL supplied by the client.
 * @returns The resolved absolute URL string.
 * @throws {HttpExceptionNoLog} 400 if the URL is malformed, ambiguous, carries
 *   credentials, targets a disallowed scheme, domain or origin, or is too long
 *   once resolved.
 */
export function resolveAndValidateRedirectUrl(
  config: RedirectConfig,
  redirectUrl?: string,
): string {
  if (!redirectUrl) {
    return config.postLoginRedirectUri;
  }

  const resolvedUrl = resolveAllowedRedirectUrl(config, redirectUrl);
  if (resolvedUrl.length > REDIRECT_URL_MAX_LENGTH) {
    throw new HttpExceptionNoLog(
      REDIRECT_URL_TOO_LONG_MESSAGE,
      HttpStatus.BAD_REQUEST,
      'Bad Request',
    );
  }
  return resolvedUrl;
}

function resolveAllowedRedirectUrl(
  config: RedirectConfig,
  redirectUrl: string,
): string {
  try {
    if (AMBIGUOUS_URL_CHARACTERS.test(redirectUrl)) {
      throw new Error();
    }
    const target = new URL(redirectUrl, config.postLoginRedirectUri);
    if (!isAllowedRedirectUrl(target, config)) {
      throw new Error();
    }
    return target.toString();
  } catch {
    throw new HttpExceptionNoLog(
      'Invalid redirect URL: must be properly formed and on an allowed domain',
      HttpStatus.BAD_REQUEST,
      'Bad Request',
    );
  }
}

/**
 * Checks whether {@link target} is an allowed redirect destination.
 *
 * In every environment, URLs with {@link URL.username} or
 * {@link URL.password} (e.g. `https://other.example@allowed.example`) and
 * schemes other than `http:`/`https:` are rejected.
 *
 * **Production, or no {@link RedirectConfig.allowedRedirectDomain}** —
 * strict same-origin: the target's scheme, host and port must exactly match
 * those of {@link RedirectConfig.postLoginRedirectUri}, compared in their
 * canonical form ({@link URL.origin}).
 *
 * **Non-production with {@link RedirectConfig.allowedRedirectDomain}** —
 * two hostname classes are allowed:
 *
 * - **Loopback** (`localhost`, `127.0.0.1`, `[::1]`, matched exactly) over
 *   `http:` or `https:` with any port. This is the loopback exception of
 *   {@link https://datatracker.ietf.org/doc/html/rfc8252#section-7.3 RFC 8252},
 *   letting local frontends authenticate against deployed environments.
 * - **The configured domain or a subdomain of it**, over `https:` only
 *   (prevents protocol downgrades) and without an explicit
 *   {@link URL.port} (restricts redirects to standard HTTPS endpoints).
 *
 * @param target - The resolved redirect {@link URL} to validate.
 * @param config - Pre-loaded redirect configuration.
 * @returns `true` if the redirect target is allowed, `false` otherwise.
 */
function isAllowedRedirectUrl(target: URL, config: RedirectConfig): boolean {
  if (
    target.username ||
    target.password ||
    !REDIRECT_PROTOCOLS.has(target.protocol)
  ) {
    return false;
  }

  if (config.isProduction || !config.allowedRedirectDomain) {
    return target.origin === new URL(config.postLoginRedirectUri).origin;
  }

  if (LOOPBACK_HOSTNAMES.has(target.hostname)) {
    return true;
  }

  return (
    target.protocol === 'https:' &&
    !target.port &&
    (target.hostname === config.allowedRedirectDomain ||
      target.hostname.endsWith(`.${config.allowedRedirectDomain}`))
  );
}
