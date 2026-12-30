// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';
import { AddressSchema } from '#/validation/entities/schemas/address.schema';

// A finished check job stays at least 30 days: its ID blocks a repeated request.
const SAFENET_CHECKS_MIN_RETENTION_SECONDS = 30 * 24 * 60 * 60;

const relayRulesValidator = z
  .string()
  .refine(
    (value) => {
      if (value === undefined || value === null || value === '') {
        return false;
      }
      try {
        const parsed = JSON.parse(value);

        if (!Array.isArray(parsed)) {
          return false;
        }
        return parsed.every(
          (rule: Record<string, unknown>) =>
            typeof rule === 'object' &&
            rule !== null &&
            typeof rule.balanceMin === 'string' &&
            typeof rule.balanceMax === 'string' &&
            typeof rule.limit === 'number' &&
            BigInt(rule.balanceMin) >= 0 &&
            BigInt(rule.balanceMax) >= BigInt(rule.balanceMin) &&
            rule.limit >= 0,
        );
      } catch {
        return false;
      }
    },
    {
      error:
        'Must be a valid JSON array of objects with balances (bigint >= 0) and limit (number >= 0) properties',
    },
  )
  .optional();

function validateFieldEncryptionConfig(
  config: {
    ENCRYPTION_ENABLED?: string;
    ENCRYPTION_INDEX_KEY?: string;
    AWS_KMS_ENCRYPTION_KEY_ID?: string;
    KMS_AWS_WEB_IDENTITY_TOKEN_FILE?: string;
    KMS_AWS_ACCESS_KEY_ID?: string;
    KMS_AWS_SECRET_ACCESS_KEY?: string;
  },
  ctx: z.RefinementCtx,
): void {
  // Field encryption, when enabled, needs the blind-index key regardless
  // of environment — enabling it without the key is always broken.
  if (config.ENCRYPTION_ENABLED?.toLowerCase() !== 'true') {
    return;
  }
  for (const field of [
    'ENCRYPTION_INDEX_KEY',
    'AWS_KMS_ENCRYPTION_KEY_ID',
  ] as const) {
    if (!config[field]) {
      ctx.addIssue({
        code: 'custom',
        message: 'is required when ENCRYPTION_ENABLED is true',
        path: [field],
      });
    }
  }
  // KMS credentials come from IRSA (web identity token) or a static key
  // pair, mirroring AwsKmsService's credential resolution. Dedicated
  // KMS_AWS_* keys (like SES_AWS_*/CSV_AWS_*) so enabling field encryption
  // doesn't silently repurpose the bare AWS_ACCESS_KEY_ID/SECRET_ACCESS_KEY
  // credentials used by targeted messaging's S3 file storage, and a
  // KMS-specific web identity token file (rather than the shared
  // AWS_WEB_IDENTITY_TOKEN_FILE) so configuring IRSA for SES doesn't
  // implicitly make this client assume SES's role too.
  const hasStaticCredentials =
    !!config.KMS_AWS_ACCESS_KEY_ID && !!config.KMS_AWS_SECRET_ACCESS_KEY;
  if (!(config.KMS_AWS_WEB_IDENTITY_TOKEN_FILE || hasStaticCredentials)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'AWS credentials are required when ENCRYPTION_ENABLED is true: set KMS_AWS_WEB_IDENTITY_TOKEN_FILE, or KMS_AWS_ACCESS_KEY_ID and KMS_AWS_SECRET_ACCESS_KEY',
      path: ['KMS_AWS_WEB_IDENTITY_TOKEN_FILE'],
    });
  }
}

// OidcAuthModule and SesEmailModule always load and read these when the app
// starts, so they are required in every environment, deployed or not.
function validateStartupConfig(
  config: {
    AUTH0_API_AUDIENCE?: string;
    AUTH0_CLIENT_ID?: string;
    AUTH0_CLIENT_SECRET?: string;
    AUTH0_DOMAIN?: string;
    AUTH0_REDIRECT_URI?: string;
    AWS_SES_FROM_EMAIL?: string;
    AWS_WEB_IDENTITY_TOKEN_FILE?: string;
    SES_AWS_ACCESS_KEY_ID?: string;
    SES_AWS_SECRET_ACCESS_KEY?: string;
  },
  ctx: z.RefinementCtx,
): void {
  for (const field of [
    'AUTH0_API_AUDIENCE',
    'AUTH0_CLIENT_ID',
    'AUTH0_CLIENT_SECRET',
    'AUTH0_DOMAIN',
    'AUTH0_REDIRECT_URI',
    'AWS_SES_FROM_EMAIL',
  ] as const) {
    if (!config[field]) {
      ctx.addIssue({ code: 'custom', message: 'is required', path: [field] });
    }
  }
  const hasStaticSesCredentials =
    !!config.SES_AWS_ACCESS_KEY_ID && !!config.SES_AWS_SECRET_ACCESS_KEY;
  if (!(config.AWS_WEB_IDENTITY_TOKEN_FILE || hasStaticSesCredentials)) {
    ctx.addIssue({
      code: 'custom',
      message:
        'AWS credentials are required for SES email: set AWS_WEB_IDENTITY_TOKEN_FILE, or SES_AWS_ACCESS_KEY_ID and SES_AWS_SECRET_ACCESS_KEY',
      path: ['AWS_WEB_IDENTITY_TOKEN_FILE'],
    });
  }
}

const DomainSchema = z.string().refine(
  (val) => {
    try {
      return new URL(`https://${val}`).hostname === val;
    } catch {
      return false;
    }
  },
  { message: 'Must be a valid domain (e.g. tenant.auth0.com)' },
);

export const RootConfigurationSchema = z
  .object({
    AUTH_TOKEN: z.string(),
    AUTH_ACCOUNT_AUTHORIZATION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .max(900)
      .optional(),
    AUTH_POST_LOGIN_REDIRECT_URI: z.url(),
    AUTH_ALLOWED_REDIRECT_DOMAIN: DomainSchema.optional(),
    AUTH_ALLOWED_SIWE_DOMAINS: z.string().optional(),
    AUTH_ACCOUNT_MUTATION_ORIGINS: z
      .string()
      .refine(
        (value) =>
          value.split(',').every((entry) => {
            const origin = entry.trim();
            const url = URL.parse(origin);
            return (
              (url?.protocol === 'https:' || url?.protocol === 'http:') &&
              !url.hostname.includes('*') &&
              url.origin === origin
            );
          }),
        { error: 'Expected comma-separated HTTP(S) origins without paths' },
      )
      .optional(),
    AUTH0_API_AUDIENCE: z.string().optional(),
    AUTH0_DOMAIN: DomainSchema.optional(),
    AUTH0_CLIENT_ID: z.string().optional(),
    BILLING_WEBHOOK_JWT_PUBLIC_KEY: z.string().optional(),
    BILLING_WEBHOOK_JWT_ISSUER: z.string().optional(),
    BILLING_WEBHOOK_JWT_KMS_KEY_ID: z.string().optional(),
    // Only consumed by scripts/generate-token.ts, never by the running app.
    // Declared here so the production guard below can see it.
    BILLING_WEBHOOK_JWT_PRIVATE_KEY: z.string().optional(),
    AUTH0_CLIENT_SECRET: z.string().optional(),
    AUTH0_REDIRECT_URI: z.url().optional(),
    AUTH0_SCOPE: z.string().optional(),
    AUTH0_JWKS_CACHE_MAX_AGE_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    AUTH0_JWKS_COOLDOWN_MILLISECONDS: z.coerce.number().int().min(1).optional(),
    // Minimum 1s: the OIDC state cookie TTL is floored to whole seconds, so a
    // sub-second value would collapse to a 1s cookie and break the callback
    // state check. Fail fast on misconfiguration instead.
    AUTH_STATE_TTL_MILLISECONDS: z.coerce.number().int().min(1_000).optional(),
    // Feeds `AuthPayload.hasFreshMfa`, which compares against it numerically.
    // An unparseable value yields NaN, every comparison against NaN is false,
    // and every OIDC user is locked out of gated Workspace actions with a 403
    // that looks like the identity provider failing. Fail at boot instead.
    AUTH_ELEVATION_WINDOW_SECONDS: z.coerce.number().int().min(1).optional(),
    AWS_ACCESS_KEY_ID: z.string().optional(),
    AWS_KMS_ENCRYPTION_KEY_ID: z.string().optional(),
    AWS_SECRET_ACCESS_KEY: z.string().optional(),
    AWS_REGION: z.string().optional(),
    AWS_SES_FROM_EMAIL: z.email().optional(),
    AWS_SES_FROM_NAME: z.string().optional(),
    AWS_WEB_IDENTITY_TOKEN_FILE: z.string().optional(),
    KMS_AWS_ACCESS_KEY_ID: z.string().optional(),
    KMS_AWS_SECRET_ACCESS_KEY: z.string().optional(),
    KMS_AWS_WEB_IDENTITY_TOKEN_FILE: z.string().optional(),
    SES_AWS_ACCESS_KEY_ID: z.string().optional(),
    SES_AWS_SECRET_ACCESS_KEY: z.string().optional(),
    FF_AUTH_SERVICE: z.string().optional(),
    FF_BILLING_SERVICE: z.string().optional(),
    FF_MFA_STEP_UP: z.string().optional(),
    FF_SAFE_SHIELD_CORE_DISABLED: z.string().optional(),
    FF_SAFENET: z.string().optional(),
    FF_GUARD_POLICIES: z.string().optional(),
    FF_MONTH_END_CAPTURE: z.string().optional(),
    MONTH_END_CAPTURE_ZERION_REQUESTS_PER_SECOND: z.coerce
      .number()
      .positive()
      .optional(),
    MONTH_END_CAPTURE_QUEUE_ATTEMPTS: z.coerce.number().int().min(1).optional(),
    MONTH_END_CAPTURE_QUEUE_BACKOFF_DELAY: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    FF_WORKSPACE_REPORTS: z.string().optional(),
    REPORTS_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    REPORTS_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    REPORTS_LIVE_MAX_CONCURRENT_REQUESTS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SAFENET_CONSENSUS_ADDRESS: AddressSchema.optional(),
    SAFENET_ORACLE_ADDRESS: AddressSchema.optional(),
    SAFENET_RPC_URI: z.url().optional(),
    SAFENET_PAYER_SAFE_ADDRESS: AddressSchema.optional(),
    SAFENET_POLL_INTERVAL_MS: z.coerce.number().int().min(1).optional(),
    SAFENET_POLL_TIMEOUT_MS: z.coerce.number().int().min(1).optional(),
    SAFENET_PAYER_KMS_KEY_ID: z.string().optional(),
    SAFENET_PAYER_KMS_CONNECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SAFENET_PAYER_KMS_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SAFENET_CHECKS_QUEUE_ATTEMPTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(10)
      .optional(),
    SAFENET_CHECKS_QUEUE_BACKOFF_TYPE: z
      .enum(['fixed', 'exponential'])
      .optional(),
    SAFENET_CHECKS_QUEUE_BACKOFF_DELAY: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    SAFENET_CHECKS_QUEUE_REMOVE_ON_COMPLETE_AGE: z.coerce
      .number()
      .int()
      .min(SAFENET_CHECKS_MIN_RETENTION_SECONDS)
      .optional(),
    SAFENET_CHECKS_QUEUE_REMOVE_ON_FAIL_AGE: z.coerce
      .number()
      .int()
      .min(SAFENET_CHECKS_MIN_RETENTION_SECONDS)
      .optional(),
    SAFENET_CHECKS_PER_SPACE_PER_DAY: z.coerce.number().int().min(1).optional(),
    FF_ZERION_TESTNETS_ENABLED: z.string().optional(),
    CGW_ENV: z.string().optional(),
    CIRCUIT_BREAKER_THRESHOLD: z.coerce.number().int().min(1).optional(),
    CIRCUIT_BREAKER_TIMEOUT: z.coerce.number().int().min(0).optional(),
    CIRCUIT_BREAKER_ROLLING_WINDOW: z.coerce.number().int().min(0).optional(),
    CIRCUIT_BREAKER_HALF_OPEN_FAILURE_RATE_THRESHOLD: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional(),
    // Per-caller bound on the unauthenticated token metadata routes. A zero or
    // negative budget would reject every caller, so fail at boot instead.
    TOKENS_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    TOKENS_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).optional(),
    PORTFOLIO_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    PORTFOLIO_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    POSITIONS_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    POSITIONS_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PORTFOLIO_SUMMARIES_RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PORTFOLIO_SUMMARIES_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PORTFOLIO_CACHE_TTL_AFTER_TRANSACTION_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PORTFOLIO_CLEAR_COOLDOWN_SECONDS: z.coerce.number().int().min(1).optional(),
    PORTFOLIO_CLEAR_RECENT_SECONDS: z.coerce.number().int().min(1).optional(),
    PORTFOLIO_CLEAR_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    PORTFOLIO_CLEAR_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SAFE_CONFIG_CGW_KEY: z.string().min(1).optional(),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace'])
      .optional(),
    UNDICI_CONNECTIONS: z.coerce.number().int().min(1).optional(),
    UNDICI_PIPELINING: z.coerce.number().int().min(0).optional(),
    UNDICI_CONNECT_TIMEOUT_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    UNDICI_KEEP_ALIVE_TIMEOUT_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    UNDICI_KEEP_ALIVE_MAX_TIMEOUT_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    ENTITLEMENTS_ENFORCEMENT_STARTS_AT: z.iso.datetime().optional(),
    ENTITLEMENTS_GRACE_PERIOD_CLAIM_ENDS_AT: z.iso.datetime().optional(),
    DECODED_DATA_NOT_FOUND_EXPIRE_TIME_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    EXPIRATION_DEVIATE_PERCENT: z.coerce.number().min(0).max(100).optional(),
    EXPIRATION_TIME_DECODED_DATA_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    EXPIRATION_TIME_ENTITLEMENTS_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    EXPIRATION_TIME_SWAPS_SECONDS: z.coerce.number().int().min(0).optional(),
    SWAPS_ORDER_SETTLED_AFTER_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    SAFE_NOT_FOUND_EXPIRE_TIME_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    SWAPS_NOT_FOUND_EXPIRE_TIME_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    OWNERS_TTL_SECONDS: z.coerce.number().int().min(0).optional(),
    FINGERPRINT_ENCRYPTION_KEY: z.string(),
    INFURA_API_KEY: z.string(),
    JWT_ISSUER: z.string(),
    JWT_SECRET: z.string(),
    PUSH_NOTIFICATIONS_API_PROJECT: z.string(),
    PUSH_NOTIFICATIONS_API_SERVICE_ACCOUNT_CLIENT_EMAIL: z.email(),
    PUSH_NOTIFICATIONS_API_SERVICE_ACCOUNT_PRIVATE_KEY: z.string(),
    PUSH_NOTIFICATIONS_SUBSCRIBER_LOOKUP_TIMEOUT_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PUSH_NOTIFICATIONS_MAX_EARLY_SUBSCRIBER_LOOKUPS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    PUSH_NOTIFICATIONS_API_OAUTH2_TOKEN_TTL_BUFFER_IN_SECONDS: z.coerce
      .number()
      .min(1)
      .max(3599)
      .optional(),
    RELAY_PROVIDER_API_KEY: z.string(),
    SAFE_QUEUE_SERVICE_BASE_URI: z.url().optional(),
    SAFE_QUEUE_SERVICE_API_KEY: z.string().trim().min(1).optional(),
    USE_SAFE_QUEUE_SERVICE_VPC_URL: z.coerce.boolean().optional(),
    // Relay-fee configuration
    FEE_SERVICE_BASE_URI: z.url().optional(),
    RELAY_FEE_PREVIEW_TTL_SECONDS: z.coerce.number().int().min(0).optional(),
    // Sponsored relay limits
    RELAY_SPONSORSHIP_ENABLED: z.enum(['true', 'false']).optional(),
    RELAY_SPONSORSHIP_CHAIN_CAP: z.coerce.number().int().min(0).optional(),
    RELAY_SPONSORSHIP_CHAIN_CAP_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    RELAY_SPONSORSHIP_CHAIN_CAP_WARNING_PERCENT: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .optional(),
    // Policy configuration
    POLICIES_MAX_CONFIGURATION_REQUESTS_PER_SPACE: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    POLICIES_INDEXER_LAG_SECONDS: z.coerce.number().int().min(0).optional(),
    // Policy indexer configuration
    POLICY_INDEXER_BASE_URI: z.url().optional(),
    POLICY_INDEXER_API_KEY: z.string().trim().min(1).optional(),
    POLICY_INDEXER_EXPIRE_TIME_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    POLICY_BATCH_SIZE: z.coerce.number().int().min(1).optional(),
    // safe-auth-service configuration
    SAFE_AUTH_SERVICE_BASE_URI: z.url().optional(),
    SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_KEY_ID: z
      .string()
      .trim()
      .min(1)
      .optional(),
    SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_CONNECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_REQUEST_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    // Local development only: signs the provision tokens where there is no KMS.
    SAFE_AUTH_SERVICE_PROVISION_JWT_PRIVATE_KEY: z.string().optional(),
    // Safe billing service configuration
    SAFE_BILLING_SERVICE_BASE_URI: z.url().optional(),
    SAFE_BILLING_SERVICE_API_TOKEN: z.string().optional(),
    SAFE_BILLING_SERVICE_REQUEST_TIMEOUT_MILLISECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_SEPOLIA_SAFE_TOKEN_ADDRESS: z.string().optional(),
    RELAY_NO_FEE_CAMPAIGN_SEPOLIA_START_TIMESTAMP: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_SEPOLIA_END_TIMESTAMP: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_SEPOLIA_MAX_GAS_LIMIT: z.coerce
      .number()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_SEPOLIA_RELAY_RULES: relayRulesValidator,
    RELAY_NO_FEE_CAMPAIGN_MAINNET_SAFE_TOKEN_ADDRESS: z.string().optional(),
    RELAY_NO_FEE_CAMPAIGN_MAINNET_START_TIMESTAMP: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_MAINNET_END_TIMESTAMP: z.coerce
      .number()
      .int()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_MAINNET_MAX_GAS_LIMIT: z.coerce
      .number()
      .min(0)
      .optional(),
    RELAY_NO_FEE_CAMPAIGN_MAINNET_RELAY_RULES: relayRulesValidator,
    STAKING_API_KEY: z.string(),
    STAKING_TESTNET_API_KEY: z.string(),
    SWAPS_API_KEY: z.string(),
    TARGETED_MESSAGING_FILE_STORAGE_TYPE: z.enum(['local', 'aws']).optional(),
    CSV_EXPORT_FILE_STORAGE_TYPE: z.enum(['local', 'aws']).optional(),
    SPACES_INVITE_TTL_MS: z.coerce.number().int().min(1).optional(),
    SPACES_INVITE_EMAILS_MAX_PER_WORKSPACE: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_INVITE_EMAILS_COOLDOWN_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_INVITE_EMAILS_MAX_PER_INVITEE: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_INVITE_EMAILS_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_INVITE_RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    SPACES_INVITE_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_TRANSACTION_QUEUE_MAX_PAGES: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_TRANSACTION_NOTES_DELETE_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_TRANSACTION_NOTES_RATE_LIMIT_MAX: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    SPACES_TRANSACTION_NOTES_RATE_LIMIT_WINDOW_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .optional(),
    ENCRYPTION_ENABLED: z.string().optional(),
    ENCRYPTION_INDEX_KEY: z.string().optional(),
    CSV_AWS_ACCESS_KEY_ID: z.string().optional(),
    CSV_AWS_SECRET_ACCESS_KEY: z.string().optional(),
    CSV_EXPORT_QUEUE_CONCURRENCY: z.coerce.number().min(1).optional(),
    PUSH_NOTIFICATION_QUEUE_CONCURRENCY: z.coerce.number().min(1).optional(),
    EMAIL_QUEUE_CONCURRENCY: z.coerce.number().min(1).optional(),
    BLOCKAID_CLIENT_API_KEY: z.string().optional(),
    TX_SERVICE_API_KEY: z.string().trim().min(1).optional(),
    CAPTCHA_ENABLED: z.string().optional().default('false'),
    CAPTCHA_SECRET_KEY: z.string().optional(),
  })
  .superRefine((config, ctx) => {
    // These fields are only required in deployed (production/staging) environments.
    const isDeployedEnv =
      !!config.CGW_ENV && ['production', 'staging'].includes(config.CGW_ENV);

    // The billing webhook signing key must never live in deployed environments —
    // tokens are long-lived and minted via KMS there (see scripts/generate-token.ts).
    if (isDeployedEnv && config.BILLING_WEBHOOK_JWT_PRIVATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        message:
          'must not be set in production and staging environments; sign via KMS (BILLING_WEBHOOK_JWT_KMS_KEY_ID) instead',
        path: ['BILLING_WEBHOOK_JWT_PRIVATE_KEY'],
      });
    }

    // Provision tokens create users with no proof from them, so the key that
    // signs them never lives outside KMS in deployed environments.
    if (isDeployedEnv && config.SAFE_AUTH_SERVICE_PROVISION_JWT_PRIVATE_KEY) {
      ctx.addIssue({
        code: 'custom',
        message:
          'must not be set in production and staging environments; sign via KMS (SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_KEY_ID) instead',
        path: ['SAFE_AUTH_SERVICE_PROVISION_JWT_PRIVATE_KEY'],
      });
    }

    // Production binds SiWe messages to the origins it serves; staging and
    // other environments may leave the list unset, which skips the check.
    if (config.CGW_ENV === 'production' && !config.AUTH_ALLOWED_SIWE_DOMAINS) {
      ctx.addIssue({
        code: 'custom',
        message: 'is required in the production environment',
        path: ['AUTH_ALLOWED_SIWE_DOMAINS'],
      });
    }

    // Field encryption validation runs regardless of environment: enabling it
    // without its dependencies is always broken, deployed or not.
    validateFieldEncryptionConfig(config, ctx);
    validateStartupConfig(config, ctx);

    if (!isDeployedEnv) {
      return;
    }
    const isAuthServiceEnabled =
      config.FF_AUTH_SERVICE?.toLowerCase() === 'true';
    const isBillingServiceEnabled =
      config.FF_BILLING_SERVICE?.toLowerCase() === 'true';

    for (const {
      field,
      requiredWhen = true,
      message = 'is required in production and staging environments',
    } of [
      { field: 'AWS_ACCESS_KEY_ID' },
      { field: 'AWS_KMS_ENCRYPTION_KEY_ID' },
      { field: 'AWS_SECRET_ACCESS_KEY' },
      { field: 'AWS_REGION' },
      { field: 'CSV_AWS_ACCESS_KEY_ID' },
      { field: 'CSV_AWS_SECRET_ACCESS_KEY' },
      { field: 'BLOCKAID_CLIENT_API_KEY' },
      {
        field: 'SAFE_AUTH_SERVICE_BASE_URI',
        requiredWhen: isAuthServiceEnabled,
        message:
          'is required in production and staging environments when the auth service is enabled',
      },
      {
        field: 'SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_KEY_ID',
        requiredWhen: isAuthServiceEnabled,
        message:
          'is required in production and staging environments when the auth service is enabled',
      },
      // SES permissions are set via IRSA in deployed environments, not static AWS keys.
      { field: 'AWS_WEB_IDENTITY_TOKEN_FILE' },
      {
        field: 'SAFE_BILLING_SERVICE_API_TOKEN',
        requiredWhen: isBillingServiceEnabled,
        message:
          'is required in production and staging environments when the billing service is enabled',
      },
      {
        field: 'SAFE_BILLING_SERVICE_BASE_URI',
        requiredWhen: isBillingServiceEnabled,
        message:
          'is required in production and staging environments when the billing service is enabled',
      },
      {
        field: 'BILLING_WEBHOOK_JWT_PUBLIC_KEY',
        requiredWhen: isBillingServiceEnabled,
        message:
          'is required in production and staging environments when the billing service is enabled',
      },
    ]) {
      if (requiredWhen && !(config as Record<string, unknown>)[field]) {
        ctx.addIssue({ code: 'custom', message, path: [field] });
      }
    }
  });

export type FileStorageType = z.infer<
  typeof RootConfigurationSchema
>['TARGETED_MESSAGING_FILE_STORAGE_TYPE'];
