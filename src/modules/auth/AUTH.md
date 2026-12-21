<!--
  SPDX-License-Identifier: FSL-1.1-MIT
 -->

# Authentication Module

This module implements two authentication strategies that can be enabled independently via feature flags:

- **SiWe** (Sign-In with Ethereum) — wallet-based auth
- **OIDC/Auth0** — OAuth 2.0 authorization code flow via Auth0

Both strategies produce a signed internal JWT stored in an HTTP-only cookie. The rest of the application verifies that cookie uniformly via `AuthGuard`, regardless of how the user authenticated.

---

## Feature Flags

| Flag        | Env var             | Effect                       |
| ----------- | ------------------- | ---------------------------- |
| `auth`      | `FF_AUTH=true`      | Enables SiWe endpoints       |
| `oidc_auth` | `FF_OIDC_AUTH=true` | Enables OIDC/Auth0 endpoints |

Both can be enabled simultaneously.

---

## SiWe Flow

```
Client                          Gateway
  │                                │
  ├─ GET /v1/auth/nonce ──────────►│ generates nonce, stores in cache
  │◄──────────────────── { nonce } ─┤
  │                                │
  │  (user signs EIP-4361 message) │
  │                                │
  ├─ POST /v1/auth/verify ────────►│ validates signature + nonce
  │  { message, signature }        │ resolves/creates user by wallet address
  │                                │ signs internal JWT (SiweAuthPayload)
  │◄───── Set-Cookie: access_token ─┤
  │                                │
  ├─ GET /v1/auth/me ─────────────►│ AuthGuard verifies cookie JWT
  │◄─── { id, authMethod, signerAddress } ─┤
  │                                │
  ├─ POST /v1/auth/logout ────────►│ clears access_token cookie
```

### JWT payload (SiWe)

```json
{
  "sub": "42",
  "auth_method": "siwe",
  "chain_id": "1",
  "signer_address": "0xabc..."
}
```

---

## OIDC/Auth0 Flow

```
Client                          Gateway                        Auth0
  │                                │                              │
  ├─ GET /v1/auth/oidc/authorize ─►│ generate CSRF token          │
  │                                │ generate PKCE code_verifier  │
  │                                │ sign state, set state cookie │
  │                                │ build authorize URL          │
  │                                │  (state, code_challenge) ───►│
  │◄──── 302 redirect to Auth0 ────┤                              │
  │                                │                              │
  │  (user authenticates at Auth0) │                              │
  │                                │                              │
  │◄──── 302 redirect to callback ─┼──────────────────────────────┤
  │                                │   ?code=...&state=...        │
  ├─ GET /v1/auth/oidc/callback ──►│ verify state, match cookie   │
  │                                │ clear state cookie           │
  │                                │ exchange code + code_verifier│
  │                                │  for token ─────────────────►│
  │                                │◄──── Auth0 JWT ──────────────┤
  │                                │ verify JWT signature + claims│
  │                                │ resolve/create user by sub   │
  │                                │ sign internal JWT (OidcAuthPayload)
  │◄──── Set-Cookie: access_token ─┤                              │
  │◄──── 302 redirect to app ──────┤                              │
```

### JWT payload (OIDC)

```json
{
  "sub": "7",
  "auth_method": "oidc"
}
```

The Auth0 `sub` (external user ID) is mapped to the internal user ID at login. Subsequent requests only carry the internal ID.

### `redirect_url` query parameter

`/v1/auth/oidc/authorize` accepts an optional `redirect_url` query parameter. It is validated against the redirect allowlist (same-origin with `AUTH_POST_LOGIN_REDIRECT_URI` in production) and must be at most 2048 characters once resolved (`400` otherwise), then signed into the state so it can be recovered after the Auth0 round-trip. The callback checks it against the allowlist again before redirecting, and falls back to `AUTH_POST_LOGIN_REDIRECT_URI` if it no longer passes.

### CSRF and PKCE protection

The `state` parameter passed through Auth0 is an HS256 JWT signed with `JWT_SECRET`, with the audience `oidc-state` so it can never be used as a session token, nor a session token as a state:

```json
{ "csrf": "<64-char hex>", "redirectUrl": "https://...", "enroll": true, "elevate": true, "iat": 1700000000, "exp": 1700000300, "aud": "oidc-state", "iss": "<JWT_ISSUER>" }
```

It expires after `AUTH_STATE_TTL_MILLISECONDS`. The callback trusts `redirectUrl`, `enroll` and `elevate` only from a state that verifies.

The login also uses PKCE ([RFC 7636](https://datatracker.ietf.org/doc/html/rfc7636)). The authorize route generates a random `code_verifier` (32 bytes, base64url) and sends only its S256 `code_challenge` to Auth0. The callback sends the `code_verifier` with the code in the token exchange (form body, never a URL), so a stolen authorization code cannot be redeemed without it.

Both values are stored in a short-lived HTTP-only cookie (`__Host-auth_state`, 5 min TTL) as `<state>.<code_verifier>`. The verifier is never part of `state`, which travels through the browser URL. On callback, the gateway verifies the cookie's state and compares it against the `state` query param before proceeding. A cookie that is missing, that has no valid verifier, or whose state does not verify, is rejected. The state cookie is always cleared at the start of the callback handler, regardless of outcome. A browser holds one sign-in at a time: starting another replaces the cookie, so only the most recent one can complete, and only if its callback is the first to arrive (any callback clears the cookie).

### Callback error handling

The callback **never returns an HTTP error response**. All failures redirect the browser back to the app with an `?error=<code>` query parameter:

| Scenario                                                                  | `error` value                          |
| ------------------------------------------------------------------------- | -------------------------------------- |
| Auth0 reports an error (e.g. user denied)                                 | forwarded as-is (e.g. `access_denied`) |
| Missing `code` or `state` in callback                                     | `invalid_request`                      |
| State cookie missing or without a PKCE verifier                           | `invalid_request`                      |
| State malformed, tampered with or expired                                 | `invalid_request`                      |
| State cookie mismatch                                                     | `invalid_request`                      |
| Code exchange (incl. a rejected PKCE verifier) or JWT verification failed | `authentication_failed`                |

The redirect target is the `redirectUrl` of the state cookie's verified state when it still passes the redirect allowlist, or `AUTH_POST_LOGIN_REDIRECT_URI` otherwise. A state mismatch always uses `AUTH_POST_LOGIN_REDIRECT_URI`. No session cookie is set on any failure.

---

## Auth0 Configuration

| Env var                | Description                                  |
| ---------------------- | -------------------------------------------- |
| `AUTH0_DOMAIN`         | Auth0 tenant domain, e.g. `tenant.auth0.com` |
| `AUTH0_CLIENT_ID`      | Application client ID                        |
| `AUTH0_CLIENT_SECRET`  | Application client secret                    |
| `AUTH0_REDIRECT_URI`   | Callback URL (must be allowlisted in Auth0)  |
| `AUTH0_API_AUDIENCE`   | API identifier (audience claim in tokens)    |
| `AUTH0_SIGNING_SECRET` | HS256 secret for verifying Auth0 JWTs        |
| `AUTH0_SCOPE`          | Requested scopes, defaults to `openid`       |

Auth0 tokens are verified using **HS256** (HMAC-SHA256). The verifier checks issuer (`https://{domain}/`), audience, and signature before extracting claims. The Auth0 `sub` (external user ID) is then mapped to an internal numeric user ID via `usersRepository.findOrCreateByExtUserId()`.

> **Auth0 dashboard requirements:** Both redirect URLs must be allowlisted in the Auth0 application settings:
>
> - `AUTH0_REDIRECT_URI` (the callback URL) must be added to **Allowed Callback URLs**
> - The post-login redirect target (`AUTH_POST_LOGIN_REDIRECT_URI`) must be added to **Allowed Logout URLs**
>
> Requests using URLs not on these lists will be rejected by Auth0.

---

## Auth0 Connection Types

The authorize URL accepts an optional `connection` parameter to pre-select the identity provider:

- `email` — passwordless email link
- `google-oauth2` — Google social login

If omitted, Auth0 shows its default login page.

---

## Cookies

| Cookie              | Content                                              | Flags                                                              |
| ------------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| `access_token`      | Signed internal JWT                                  | `HttpOnly`, `Secure`, `SameSite=Lax` (prod)                        |
| `__Host-auth_state` | Signed state + PKCE code verifier (OIDC only, 5 min) | `HttpOnly`, `Secure`, `Path=/`, no `Domain`, `SameSite=Lax` (prod) |

In non-production environments `SameSite` is set to `none` to support cross-origin development setups.

---

## Guards and Decorators

### `AuthGuard`

Extracts and verifies the `access_token` cookie. Adds the decoded `AuthPayload` to the request. Use for endpoints that require authentication.

```typescript
@UseGuards(AuthGuard)
@Get('me')
getMe(@Auth() authPayload: AuthPayload) { ... }
```

### `OptionalAuthGuard`

Same as `AuthGuard` but allows unauthenticated requests through. The payload will be empty if no valid token is present.

### `OidcAuthRateLimitGuard`

Applied at the **controller level** on `OidcAuthController`, so it covers both `/oidc/authorize` and `/oidc/callback`. Configured via `AUTH_RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_WINDOW_SECONDS`.

### `@Auth()` decorator

Parameter decorator that extracts the `AuthPayload` from the request object.

---

## `AuthPayload`

A single class representing the decoded JWT for either strategy:

```typescript
class AuthPayload {
  sub?: string; // internal user ID
  auth_method?: 'siwe' | 'oidc';
  chain_id?: string; // SiWe only
  signer_address?: Address; // SiWe only

  isAuthenticated(): boolean;
  isSiwe(): boolean; // type-narrows to SiweAuthPayload
  isOidc(): boolean; // type-narrows to OidcAuthPayload
  isForChain(chainId): boolean;
  isForSigner(address): boolean; // case-insensitive — handles checksummed vs non-checksummed
  getUserId(): string | undefined;
}
```

Use `assertAuthenticated(payload)` from `utils/assert-authenticated.utils.ts` to narrow the type and throw a `ForbiddenException` if the user is not authenticated.

---

## Logout

| Endpoint                        | Behaviour                                                                                                                                    |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/auth/logout`          | Clears `access_token` cookie, returns 200                                                                                                    |
| `POST /v1/auth/logout/redirect` | Clears cookie; if Auth0 configured, redirects through `https://{domain}/v2/logout?returnTo=...`; otherwise redirects to provided/default URL |

---

## Token Validity

- Default max lifetime: **24 hours** (`AUTH_VALIDITY_PERIOD_SECONDS`, default `86400`)
- SiWe messages may include `expirationTime`; gateway enforces whichever is shorter
- SiWe messages may include `notBefore`; if present, the JWT `nbf` claim is set to it, or to the server's current time if `notBefore` is still in the future (see the skew below), so the token is valid as soon as it is issued
- SiWe message time bounds (`issuedAt`, `expirationTime`, `notBefore`) are validated with a tolerated clock skew between client and server (`AUTH_CLOCK_SKEW_SECONDS`, default `30`) to avoid rejecting valid messages when clocks are slightly out of sync
- To issue a token, `expirationTime` must be later than `notBefore` and leave at least `MIN_TOKEN_LIFETIME_SECONDS` (2 seconds) of real time after flooring to whole seconds, both before and after the wallet lookup; otherwise the sign-in is rejected with `401 Invalid message`, the same response as a message expired beyond the skew
- Auth0 tokens inherit their `exp` from Auth0; the cookie `maxAge` is derived from the JWT `exp` claim
- Logout redirect checks `auth_method` from the current token (without re-verifying it) to decide whether to route through Auth0's logout endpoint

---

## Account writes

Every `/v1/users` write (`POST /wallet`, `POST /wallet/add`, `DELETE /wallet/:address`, `DELETE /`, `POST /authorization-challenges`) needs an `Origin` header listed in `AUTH_ACCOUNT_MUTATION_ORIGINS`, or it gets `403 untrusted_origin`.

Linking a wallet, removing a wallet and deleting the account also need fresh authorization:

- **SiWe:** `POST /v1/users/authorization-challenges` with the action (and `walletAddress` for wallet actions) returns a `challengeId` and a `message`. The current signer signs the message, and the client sends both in `X-Account-Authorization-Challenge` and `X-Account-Authorization-Signature` on the write. The challenge is bound to the session cookie, origin, action and wallet, and is consumed in the write transaction: it works once, and survives only if the write rolls back. Otherwise `403 account_authorization_required`.
- **OIDC:** account deletion needs MFA within `AUTH_ELEVATION_WINDOW_SECONDS` when `FF_MFA_STEP_UP` is on, or `403 elevation_required`. OIDC sessions can't request a challenge (`403 siwe_session_required`).

---

## Redirect Validation

Redirect targets (logout, OIDC authorization, billing and Workspace setup return URLs) are validated against `AUTH_POST_LOGIN_REDIRECT_URI` by `resolveAndValidateRedirectUrl`. With no target the gateway uses `AUTH_POST_LOGIN_REDIRECT_URI`; a target that fails validation is refused with `400` and never redirected to.

- Always rejected: URLs with credentials (`user:pass@`), schemes other than `http:`/`https:`, backslashes, control characters or whitespace, malformed URLs
- Production, or `AUTH_ALLOWED_REDIRECT_DOMAIN` unset: scheme, host and port must equal those of `AUTH_POST_LOGIN_REDIRECT_URI`
- Non-production with `AUTH_ALLOWED_REDIRECT_DOMAIN`: that domain or a subdomain over `https:` without an explicit port, or `localhost`/`127.0.0.1`/`[::1]` over `http:` or `https:` on any port

---

## Other Auth Config

| Env var                                  | Default                                  | Description                                                |
| ---------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| `AUTH_NONCE_TTL_SECONDS`                 | `300`                                    | How long a SiWe nonce is valid                             |
| `AUTH_VALIDITY_PERIOD_SECONDS`           | `86400`                                  | Max token lifetime                                         |
| `AUTH_CLOCK_SKEW_SECONDS`                | `30`                                     | Tolerated client/server clock skew for SiWe time bounds    |
| `AUTH_STATE_TTL_MILLISECONDS`            | `300000`                                 | OIDC state and state cookie TTL                            |
| `AUTH_POST_LOGIN_REDIRECT_URI`           | —                                        | Required. Default redirect after login                     |
| `AUTH_ALLOWED_REDIRECT_DOMAIN`           | —                                        | Optional. Extra allowed redirect domain (non-prod)         |
| `AUTH_RATE_LIMIT_MAX`                    | `5`                                      | OIDC and challenge requests per window, per route          |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS`         | `60`                                     | Rate limit window                                          |
| `AUTH_ACCOUNT_MUTATION_ORIGINS`          | origin of `AUTH_POST_LOGIN_REDIRECT_URI` | Comma-separated origins allowed to write to `/v1/users`    |
| `AUTH_ACCOUNT_AUTHORIZATION_TTL_SECONDS` | `300`                                    | Lifetime of an account authorization challenge (max `900`) |

---

## Module Structure

```
auth/
├── auth.module.ts                  # SiWe module
├── domain/
│   ├── auth.repository.ts          # JWT sign/verify (shared by both flows)
│   └── entities/auth-payload.entity.ts
├── oidc/
│   ├── oidc-auth.module.ts         # OIDC module
│   ├── auth0/                      # Auth0 data source + token verifier
│   └── routes/                     # OIDC controller, service, guards
├── routes/                         # SiWe controller, service, guards, decorators
└── utils/                          # Cookie config, token expiry, redirect validation
```

`AuthRepositoryModule` is a shared module imported by both `AuthModule` and `OidcAuthModule`, exposing the JWT repository to each.
