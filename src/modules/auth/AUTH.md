<!--
  SPDX-License-Identifier: FSL-1.1-MIT
 -->

# Authentication Module

This module implements two authentication strategies:

- **SiWe** (Sign-In with Ethereum) — wallet-based auth
- **OIDC/Auth0** — OAuth 2.0 authorization code flow via Auth0

Both strategies produce a signed internal JWT stored in an HTTP-only cookie. The rest of the application verifies that cookie uniformly via `AuthGuard`, regardless of how the user authenticated.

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

Auth0 tokens are verified using **HS256** (HMAC-SHA256). The verifier checks issuer (`https://{domain}/`), audience, and signature before extracting claims. The Auth0 `sub` (external user ID) is then mapped to an internal numeric user ID via `usersRepository.findOrCreateByExtUserIdAndEmail()`.

> **Auth0 dashboard requirements:** Both redirect URLs must be allowlisted in the Auth0 application settings:
>
> - `AUTH0_REDIRECT_URI` (the callback URL) must be added to **Allowed Callback URLs**
> - The post-login redirect target (`AUTH_POST_LOGIN_REDIRECT_URI`) must be added to **Allowed Logout URLs**
>
> Requests using URLs not on these lists will be rejected by Auth0.

### Provisioning in safe-auth-service

With `FF_AUTH_SERVICE=true`, the gateway gets an account in safe-auth-service for every user it creates, and stores its UUID in `users.auth_user_id`. A login that finds an existing user makes no call.

| New user created by                    | Identity sent           | When the call fails                                                     |
| -------------------------------------- | ----------------------- | ----------------------------------------------------------------------- |
| SIWE login, or `POST /v1/users/wallet` | Wallet address          | The signup succeeds, `auth_user_id` stays empty and a warning is logged |
| Auth0 login                            | Email                   | Same as above                                                           |
| Workspace invite                       | Wallet address or email | The whole invite request fails with a 503 and nobody is invited         |

Signup and invites do not send the Auth0 `sub`. A failed invite can leave an account in safe-auth-service that has only the email, and provisioning by `sub` would create a second account for that person.

An invite also fails, with a 409, when the user record of an existing invitee is deleted, or their wallet record belongs to another user, by the time the other invitees are provisioned. For example, someone deletes their account, or removes a wallet and logs in again with it, which creates a new user. Sending the invite again works.

> **One wallet per user:** provisioning assumes that a user has a single wallet. `POST /v1/users/wallet/add` and `DELETE /v1/users/wallet/:walletAddress` exist, but the Wallet app does not use them, and neither updates `users.auth_user_id` or safe-auth-service. Before users can have several wallets, solve these cases:
>
> - **Login with an added wallet:** safe-auth-service has a separate account per wallet address, so the added wallet has a different UUID from the one stored for the user.
> - **Wallet added during an invite:** if a user adds a wallet while an invite for it is being provisioned, the invite overwrites their `auth_user_id`.
> - **Removed wallet:** the user keeps the UUID of the wallet they removed. Inviting that wallet fails with a 409, and a user created by signing in with it stays without a UUID.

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

## Redirect Validation

Redirect targets (logout, OIDC authorization, billing and Workspace setup return URLs) are validated against `AUTH_POST_LOGIN_REDIRECT_URI` by `resolveAndValidateRedirectUrl`. With no target the gateway uses `AUTH_POST_LOGIN_REDIRECT_URI`; a target that fails validation is refused with `400` and never redirected to.

- Always rejected: URLs with credentials (`user:pass@`), schemes other than `http:`/`https:`, backslashes, control characters or whitespace, malformed URLs
- Production, or `AUTH_ALLOWED_REDIRECT_DOMAIN` unset: scheme, host and port must equal those of `AUTH_POST_LOGIN_REDIRECT_URI`
- Non-production with `AUTH_ALLOWED_REDIRECT_DOMAIN`: that domain or a subdomain over `https:` without an explicit port, or `localhost`/`127.0.0.1`/`[::1]` over `http:` or `https:` on any port

---

## Other Auth Config

| Env var                          | Default  | Description                                             |
| -------------------------------- | -------- | ------------------------------------------------------- |
| `AUTH_NONCE_TTL_SECONDS`         | `300`    | How long a SiWe nonce is valid                          |
| `AUTH_VALIDITY_PERIOD_SECONDS`   | `86400`  | Max token lifetime                                      |
| `AUTH_CLOCK_SKEW_SECONDS`        | `30`     | Tolerated client/server clock skew for SiWe time bounds |
| `AUTH_STATE_TTL_MILLISECONDS`    | `300000` | OIDC state and state cookie TTL                         |
| `AUTH_POST_LOGIN_REDIRECT_URI`   | —        | Required. Default redirect after login                  |
| `AUTH_ALLOWED_REDIRECT_DOMAIN`   | —        | Optional. Extra allowed redirect domain (non-prod)      |
| `AUTH_RATE_LIMIT_MAX`            | `5`      | OIDC requests per window                                |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS` | `60`     | Rate limit window                                       |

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
