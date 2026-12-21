// SPDX-License-Identifier: FSL-1.1-MIT
import type { RelayRules } from '#/modules/relay/domain/entities/relay.configuration';

// Custom configuration for the application

export default () => ({
  about: {
    name: 'safe-client-gateway',
    version: process.env.APPLICATION_VERSION,
    buildNumber: process.env.APPLICATION_BUILD_NUMBER,
  },
  amqp: {
    url: process.env.AMQP_URL || 'amqp://localhost:5672',
    exchange: {
      // Topic exchange of the Safe Transaction Service.
      // https://www.rabbitmq.com/tutorials/amqp-concepts#exchange-topic
      name:
        process.env.AMQP_EXCHANGE_NAME ||
        'safe-transaction-service-events-with-topics',
    },
    queue: process.env.AMQP_QUEUE || 'safe-client-gateway',
    // The AMQP Prefetch value defaults to 0.
    // Limits the number of unacknowledged messages delivered to a given channel/consumer.
    prefetch:
      process.env.AMQP_PREFETCH != null
        ? Number.parseInt(process.env.AMQP_PREFETCH, 10)
        : 100,
    heartbeatIntervalInSeconds: +(
      process.env.AMQP_HEARBEAT_INTERVAL_SECONDS || 60
    ),
    reconnectTimeInSeconds: +(process.env.AMQP_RECONNECT_TIME_SECONDS || 5),
  },
  application: {
    isProduction: process.env.CGW_ENV === 'production',
    isDevelopment: process.env.CGW_ENV === 'development',
    // Enables/disables the execution of migrations on startup.
    // Defaults to true.
    runMigrations: process.env.RUN_MIGRATIONS?.toLowerCase() !== 'false',
    port: process.env.APPLICATION_PORT || '3000',
    host: process.env.APPLICATION_HOST || '0.0.0.0',
    allowCors: process.env.ALLOW_CORS?.toLowerCase() === 'true',
  },
  auth: {
    token: process.env.AUTH_TOKEN,
    nonceTtlSeconds: Number.parseInt(
      process.env.AUTH_NONCE_TTL_SECONDS ?? `${5 * 60}`,
      10,
    ),
    maxValidityPeriodSeconds: Number.parseInt(
      process.env.AUTH_VALIDITY_PERIOD_SECONDS ?? `${24 * 60 * 60}`,
      10, // 24 hours
    ),
    clockSkewSeconds: Number.parseInt(
      process.env.AUTH_CLOCK_SKEW_SECONDS ?? `${30}`,
      10, // 30 seconds
    ),
    stateTtlMs: Number.parseInt(
      process.env.AUTH_STATE_TTL_MILLISECONDS ?? `${5 * 60 * 1_000}`,
      10, // 5 minutes
    ),
    elevationWindowSeconds: Number.parseInt(
      process.env.AUTH_ELEVATION_WINDOW_SECONDS ?? `${30 * 60}`,
      10, // 30 minutes
    ),
    postLoginRedirectUri: process.env.AUTH_POST_LOGIN_REDIRECT_URI,
    allowedRedirectDomain: process.env.AUTH_ALLOWED_REDIRECT_DOMAIN,
    allowedSiweDomains:
      process.env.AUTH_ALLOWED_SIWE_DOMAINS?.split(',')
        .map((domain) => domain.trim())
        .filter((domain) => domain.length > 0) ?? [],
    auth0: {
      domain: process.env.AUTH0_DOMAIN,
      clientId: process.env.AUTH0_CLIENT_ID,
      clientSecret: process.env.AUTH0_CLIENT_SECRET,
      redirectUri: process.env.AUTH0_REDIRECT_URI,
      audience: process.env.AUTH0_API_AUDIENCE,
      scope: process.env.AUTH0_SCOPE || 'openid',
      jwksCacheMaxAgeMs: Number.parseInt(
        process.env.AUTH0_JWKS_CACHE_MAX_AGE_MILLISECONDS ??
          `${60 * 60 * 1_000}`,
        10, // 1 hour
      ),
      jwksCooldownMs: Number.parseInt(
        process.env.AUTH0_JWKS_COOLDOWN_MILLISECONDS ?? `${30_000}`,
        10, // 30 seconds
      ),
      managementApiTokenTtlBufferInSeconds: Number.parseInt(
        process.env.AUTH0_MANAGEMENT_API_TOKEN_TTL_BUFFER_IN_SECONDS ?? `${60}`,
        10, // 60 seconds
      ),
    },
    rateLimit: {
      max: Number.parseInt(process.env.AUTH_RATE_LIMIT_MAX ?? `${5}`, 10),
      windowSeconds: Number.parseInt(
        process.env.AUTH_RATE_LIMIT_WINDOW_SECONDS ?? `${60}`,
        10,
      ),
    },
  },
  balances: {
    providers: {
      safe: {
        prices: {
          baseUri:
            process.env.PRICES_PROVIDER_API_BASE_URI ||
            'https://api.coingecko.com/api/v3',
          apiKey: process.env.PRICES_PROVIDER_API_KEY,
          pricesTtlSeconds: Number.parseInt(
            process.env.PRICES_TTL_SECONDS ?? `${300}`,
            10,
          ),
          nativeCoinPricesTtlSeconds: Number.parseInt(
            process.env.NATIVE_COINS_PRICES_TTL_SECONDS ?? `${100}`,
            10,
          ),
          notFoundPriceTtlSeconds: Number.parseInt(
            process.env.NOT_FOUND_PRICE_TTL_SECONDS ?? `${72 * 60 * 60}`,
            10,
          ),
          highRefreshRateTokens:
            process.env.HIGH_REFRESH_RATE_TOKENS?.split(',') ?? [],
          highRefreshRateTokensTtlSeconds: Number.parseInt(
            process.env.HIGH_REFRESH_RATE_TOKENS_TTL_SECONDS ?? `${30}`,
            10,
          ),
        },
      },
      zerion: {
        apiKey: process.env.ZERION_API_KEY,
        // Dedicated key for the assets-page endpoints (/portfolio and
        // /positions) so the assets page keeps working with priority,
        // unaffected by other endpoints exhausting the main account's
        // rate-limit budget.
        assetsApiKey:
          process.env.ZERION_ASSETS_API_KEY ?? process.env.ZERION_API_KEY,
        baseUri: process.env.ZERION_BASE_URI || 'https://api.zerion.io',
        // Also the source of truth for /v1/balances/supported-fiat-codes.
        currencies: [
          'USD',
          'EUR',
          'ETH',
          'AUD',
          'BTC',
          'CAD',
          'CHF',
          'CNY',
          'GBP',
          'INR',
          'JPY',
          'KRW',
          'NZD',
          'RUB',
          'TRY',
          'ZAR',
        ],
      },
    },
  },
  monthEndCapture: {
    // Shares the Zerion advanced-request quota with every other portfolio
    // fetch.
    zerionRequestsPerSecond: Number.parseFloat(
      process.env.MONTH_END_CAPTURE_ZERION_REQUESTS_PER_SECOND ?? `${1}`,
    ),
    queue: {
      removeOnComplete: { age: 24 * 60 * 60 },
      removeOnFail: { age: 24 * 60 * 60 },
      // With the backoff, the attempts run at 00:00, 00:24, 01:12, 02:48 and
      // 06:00 UTC on the 1st.
      attempts: Number.parseInt(
        process.env.MONTH_END_CAPTURE_QUEUE_ATTEMPTS ?? `${5}`,
        10,
      ),
      backoff: {
        type: 'exponential',
        delay: Number.parseInt(
          process.env.MONTH_END_CAPTURE_QUEUE_BACKOFF_DELAY ??
            `${24 * 60 * 1_000}`,
          10,
        ),
      },
    },
  },
  reports: {
    rateLimit: {
      max: Number.parseInt(process.env.REPORTS_RATE_LIMIT_MAX ?? `${30}`, 10),
      windowSeconds: Number.parseInt(
        process.env.REPORTS_RATE_LIMIT_WINDOW_SECONDS ?? `${60}`,
        10,
      ),
    },
    live: {
      maxConcurrentRequests: Number.parseInt(
        process.env.REPORTS_LIVE_MAX_CONCURRENT_REQUESTS ?? `${2}`,
        10,
      ),
    },
  },
  portfolio: {
    cache: {
      ttlSeconds: Number.parseInt(
        process.env.PORTFOLIO_CACHE_TTL_SECONDS ?? `${10}`,
        10,
      ),
      afterTransactionTtlSeconds: Number.parseInt(
        process.env.PORTFOLIO_CACHE_TTL_AFTER_TRANSACTION_SECONDS ?? `${120}`,
        10,
      ),
    },
    filters: {
      dustThresholdUsd: Number.parseFloat(
        process.env.PORTFOLIO_DUST_THRESHOLD_USD ?? `${0.001}`,
      ),
    },
    rateLimit: {
      max: Number.parseInt(
        process.env.PORTFOLIO_RATE_LIMIT_MAX ?? `${1_000}`,
        10,
      ),
      windowSeconds: Number.parseInt(
        process.env.PORTFOLIO_RATE_LIMIT_WINDOW_SECONDS ?? `${6 * 60 * 60}`,
        10,
      ),
    },
    summaries: {
      rateLimit: {
        max: Number.parseInt(
          process.env.PORTFOLIO_SUMMARIES_RATE_LIMIT_MAX ?? `${60}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.PORTFOLIO_SUMMARIES_RATE_LIMIT_WINDOW_SECONDS ?? `${60}`,
          10,
        ),
      },
    },
    clear: {
      cooldownSeconds: Number.parseInt(
        process.env.PORTFOLIO_CLEAR_COOLDOWN_SECONDS ?? `${15}`,
        10,
      ),
      recentClearSeconds: Number.parseInt(
        process.env.PORTFOLIO_CLEAR_RECENT_SECONDS ?? `${30}`,
        10,
      ),
      rateLimit: {
        max: Number.parseInt(
          process.env.PORTFOLIO_CLEAR_RATE_LIMIT_MAX ?? `${10}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.PORTFOLIO_CLEAR_RATE_LIMIT_WINDOW_SECONDS ?? `${60}`,
          10,
        ),
      },
    },
  },
  positions: {
    rateLimit: {
      max: Number.parseInt(
        process.env.POSITIONS_RATE_LIMIT_MAX ?? `${300}`,
        10,
      ),
      windowSeconds: Number.parseInt(
        process.env.POSITIONS_RATE_LIMIT_WINDOW_SECONDS ?? `${6 * 60 * 60}`,
        10,
      ),
    },
  },
  blockchain: {
    infura: {
      apiKey: process.env.INFURA_API_KEY,
    },
  },
  bridge: {
    baseUri: 'https://li.quest',
    apiKey: process.env.BRIDGE_API_KEY,
  },
  contracts: {
    trustedForDelegateCall: {
      maxSequentialPages: Number.parseInt(
        process.env.TRUSTED_CONTRACTS_MAX_SEQUENTIAL_PAGES ?? `${3}`,
        10,
      ),
    },
  },
  db: {
    migrator: {
      // Determines if database migrations should be executed. By default, it will execute
      executeMigrations:
        process.env.DB_MIGRATIONS_EXECUTE?.toLowerCase() !== 'false',
      // The number of times to retry running migrations in case of failure. Defaults to 5 retries.
      numberOfRetries: process.env.DB_MIGRATIONS_NUMBER_OF_RETRIES ?? 5,
      // The time interval (in milliseconds) to wait before retrying a failed migration. Defaults to 1000ms (1 second).
      retryAfterMs: process.env.DB_MIGRATIONS_RETRY_AFTER_MS ?? 1000, // Milliseconds
    },
    orm: {
      // Indicates if migrations should be automatically run when the ORM initializes. Set to false to control this behavior manually.
      migrationsRun: false,
      // Enables the automatic loading of entities into the ORM.
      autoLoadEntities: true,
      // Requires manual initialization of the database connection. Useful for controlling startup behavior.
      manualInitialization: true,
      // The name of the table where migrations are stored. Uses the environment variable value or defaults to '_migrations'.
      migrationsTableName:
        process.env.ORM_MIGRATION_TABLE_NAME || '_migrations',
      cache:
        process.env.ORM_CACHE_ENABLED?.toLowerCase() === 'true'
          ? {
              type: 'redis',
              options: {
                socket: {
                  host: process.env.REDIS_HOST || 'localhost',
                  port: process.env.REDIS_PORT || '6379',
                },
                username: process.env.REDIS_USER,
                password: process.env.REDIS_PASS,
              },
              duration: Number.parseInt(
                process.env.ORM_CACHE_DURATION ?? `${1000}`,
                10,
              ),
              /**
               * @todo Fix the underlying issue with the Redis client shutting down
               */
              ignoreErrors: true,
            }
          : false,
    },
    connection: {
      postgres: {
        host: process.env.POSTGRES_HOST || 'localhost',
        port: process.env.POSTGRES_PORT || '5432',
        database: process.env.POSTGRES_DB || 'safe-client-gateway',
        schema: process.env.POSTGRES_SCHEMA || 'main', //@TODO: use this schema
        username: process.env.POSTGRES_USER || 'postgres',
        password: process.env.POSTGRES_PASSWORD || 'postgres',
        ssl: {
          enabled: process.env.POSTGRES_SSL_ENABLED?.toLowerCase() === 'true',
          requestCert:
            process.env.POSTGRES_SSL_REQUEST_CERT?.toLowerCase() !== 'false',
          // If the value is not explicitly set to false, default should be true
          // If not false the server will reject any connection which is not authorized with the list of supplied CAs
          // https://nodejs.org/docs/latest-v20.x/api/tls.html#tlscreateserveroptions-secureconnectionlistener
          rejectUnauthorized:
            process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED?.toLowerCase() !==
            'false',
          caPath: process.env.POSTGRES_SSL_CA_PATH,
        },
      },
    },
  }, // TODO: Unify base URLs with staking
  earn: {
    testnet: {
      baseUri:
        process.env.STAKING_TESTNET_API_BASE_URI ||
        'https://api.testnet.kiln.fi',
      apiKey: process.env.EARN_TESTNET_API_KEY,
    },
    mainnet: {
      baseUri: process.env.STAKING_API_BASE_URI || 'https://api.kiln.fi',
      apiKey: process.env.EARN_MAINNET_API_KEY,
    },
  },
  email: {
    // AWS SES email configuration. Enabled via FF_SES_EMAIL feature flag.
    // SES region is resolved from AWS_REGION by the SDK default credential chain.
    // AWS_REGION
    ses: {
      // Verified sender email address in SES.
      fromEmail: process.env.AWS_SES_FROM_EMAIL,
      // Display name shown in the "From" field. Defaults to 'Safe'.
      fromName: process.env.AWS_SES_FROM_NAME || 'Safe',
      // SES configuration set applied to sent emails. Isolates invite email
      // reputation from the domain identity's default set. Defaults to
      // 'noreply-invites'; override per env via AWS_SES_CONFIGURATION_SET.
      configurationSet:
        process.env.AWS_SES_CONFIGURATION_SET || 'noreply-invites',
      aws: {
        accessKeyId: process.env.SES_AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.SES_AWS_SECRET_ACCESS_KEY,
        // EKS service-account token path. SES uses this for IRSA in deployed environments.
        // Never set manually: the EKS Pod Identity Webhook injects this env var (and
        // AWS_ROLE_ARN) into pods whose ServiceAccount is annotated with
        // eks.amazonaws.com/role-arn — the annotation is the only thing set in ArgoCD.
        // See https://docs.aws.amazon.com/eks/latest/userguide/pod-configuration.html
        webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE,
      },
      // BullMQ queue configuration for email sending.
      queue: {
        removeOnComplete: {
          // Time (in seconds) to keep completed jobs. Defaults to 3600 (1 hour).
          age: Number.parseInt(
            process.env.EMAIL_QUEUE_REMOVE_ON_COMPLETE_AGE ?? `${3600}`,
            10,
          ),
          // Maximum number of completed jobs to keep. Defaults to 1000.
          count: Number.parseInt(
            process.env.EMAIL_QUEUE_REMOVE_ON_COMPLETE_COUNT ?? `${1000}`,
            10,
          ),
        },
        removeOnFail: {
          // Time (in seconds) to keep failed jobs. Defaults to 86400 (24 hours).
          age: Number.parseInt(
            process.env.EMAIL_QUEUE_REMOVE_ON_FAIL_AGE ?? `${86400}`,
            10,
          ),
          // Maximum number of failed jobs to keep. Defaults to 500.
          count: Number.parseInt(
            process.env.EMAIL_QUEUE_REMOVE_ON_FAIL_COUNT ?? `${500}`,
            10,
          ),
        },
        backoff: {
          // Backoff strategy for retrying failed jobs. Defaults to 'exponential'.
          type: process.env.EMAIL_QUEUE_BACKOFF_TYPE || 'exponential',
          // Initial backoff delay in milliseconds. Defaults to 5000 (5s).
          delay: Number.parseInt(
            process.env.EMAIL_QUEUE_BACKOFF_DELAY ?? `${5000}`,
            10,
          ),
        },
        // Maximum number of retry attempts. Defaults to 3.
        attempts: Number.parseInt(
          process.env.EMAIL_QUEUE_ATTEMPTS ?? `${3}`,
          10,
        ),
        // Number of concurrent workers processing email jobs. Defaults to 5.
        concurrency: Number.parseInt(
          process.env.EMAIL_QUEUE_CONCURRENCY ?? `${5}`,
          10,
        ),
      },
    },
  },
  expirationTimeInSeconds: {
    deviatePercent: Number.parseInt(
      process.env.EXPIRATION_DEVIATE_PERCENT ?? `${10}`,
      10,
    ),
    default: Number.parseInt(
      process.env.EXPIRATION_TIME_DEFAULT_SECONDS ?? `${60}`,
      10,
    ),
    rpc: Number.parseInt(
      process.env.EXPIRATION_TIME_RPC_SECONDS ?? `${15}`,
      10,
    ),
    safenetNonce: 60,
    safenetDailyCheckCounter: 24 * 60 * 60,
    hoodi: Number.parseInt(
      process.env.HOODI_EXPIRATION_TIME_SECONDS ?? `${60}`,
      10,
    ),
    indexing: Number.parseInt(
      process.env.EXPIRATION_TIME_INDEXING_SECONDS ?? `${5}`,
      10,
    ),
    policyIndexer: Number.parseInt(
      process.env.POLICY_INDEXER_EXPIRE_TIME_SECONDS ?? `${60}`,
      10,
    ),
    staking: Number.parseInt(
      process.env.EXPIRATION_TIME_STAKING_SECONDS ?? `${60}`,
      10,
    ),
    zerionPositions: Number.parseInt(
      process.env.EXPIRATION_TIME_POSITIONS_SECONDS ?? `${300}`,
      10,
    ),
    billing: Number.parseInt(
      process.env.EXPIRATION_TIME_BILLING_SECONDS ?? `${30}`,
      10,
    ),
    entitlements: Number.parseInt(
      process.env.EXPIRATION_TIME_ENTITLEMENTS_SECONDS ?? `${300}`,
      10,
    ),
    decodedData: Number.parseInt(
      process.env.EXPIRATION_TIME_DECODED_DATA_SECONDS ?? `${3600}`,
      10,
    ),
    // Only CoW data that can no longer change is cached: app data and orders
    // in a final state. Open orders are always fetched live.
    swaps: Number.parseInt(
      process.env.EXPIRATION_TIME_SWAPS_SECONDS ?? `${24 * 60 * 60}`,
      10,
    ),
    notFound: {
      default: Number.parseInt(
        process.env.DEFAULT_NOT_FOUND_EXPIRE_TIME_SECONDS ?? `${30}`,
        10,
      ),
      contract: Number.parseInt(
        process.env.CONTRACT_NOT_FOUND_EXPIRE_TIME_SECONDS ?? `${60}`,
        10,
      ),
      decodedData: Number.parseInt(
        process.env.DECODED_DATA_NOT_FOUND_EXPIRE_TIME_SECONDS ?? `${900}`,
        10,
      ),
      token: Number.parseInt(
        process.env.TOKEN_NOT_FOUND_EXPIRE_TIME_SECONDS ?? `${60}`,
        10,
      ),
      // A missing CoW order can be created later (e.g. the next TWAP part),
      // so a 404 is not cached by default
      swaps: Number.parseInt(
        process.env.SWAPS_NOT_FOUND_EXPIRE_TIME_SECONDS ?? `${0}`,
        10,
      ),
    },
  },
  features: {
    email: process.env.FF_EMAIL?.toLowerCase() === 'true',
    sesEmail: process.env.FF_SES_EMAIL?.toLowerCase() === 'true',
    zerion: process.env.FF_ZERION_ENABLED?.toLowerCase() === 'true',
    // Zerion reports the real fiat price of testnet assets, which is zero. We
    // keep this off to serve testnets from the transaction service with
    // simulated prices (CoinGecko mainnet prices).
    zerionTestnets:
      process.env.FF_ZERION_TESTNETS_ENABLED?.toLowerCase() === 'true',
    zerionPositions:
      process.env.FF_ZERION_POSITIONS_DISABLED?.toLowerCase() !== 'true',
    debugLogs: process.env.FF_DEBUG_LOGS?.toLowerCase() === 'true',
    configHooksDebugLogs:
      process.env.FF_CONFIG_HOOKS_DEBUG_LOGS?.toLowerCase() === 'true',
    auth: process.env.FF_AUTH?.toLowerCase() === 'true',
    // Owner: Platform (PLA-2579). Gates the safe-auth-service integration
    // while users move to it. Remove the flag once provisioning is on in
    // every environment and its rollback margin has passed.
    authService: process.env.FF_AUTH_SERVICE?.toLowerCase() === 'true',
    oidc_auth: process.env.FF_OIDC_AUTH?.toLowerCase() === 'true',
    billingService: process.env.FF_BILLING_SERVICE?.toLowerCase() === 'true',
    users: process.env.FF_USERS?.toLowerCase() === 'true',
    hookHttpPostEvent:
      process.env.FF_HOOK_HTTP_POST_EVENT?.toLowerCase() === 'true',
    improvedAddressPoisoning:
      process.env.FF_IMPROVED_ADDRESS_POISONING?.toLowerCase() === 'true',
    ownersMaliciousFilter:
      process.env.FF_OWNERS_MALICIOUS_FILTER?.toLowerCase() === 'true',
    hashVerification: {
      api: process.env.FF_HASH_VERIFICATION_API?.toLowerCase() === 'true',
      proposal:
        process.env.FF_HASH_VERIFICATION_PROPOSAL?.toLowerCase() === 'true',
    },
    signatureVerification: {
      api: process.env.FF_SIGNATURE_VERIFICATION_API?.toLowerCase() === 'true',
      proposal:
        process.env.FF_SIGNATURE_VERIFICATION_PROPOSAL?.toLowerCase() ===
        'true',
    },
    messageVerification:
      process.env.FF_MESSAGE_VERIFICATION?.toLowerCase() === 'true',
    ethSign: process.env.FF_ETH_SIGN?.toLowerCase() === 'true',
    trustedDelegateCall:
      process.env.FF_TRUSTED_DELEGATE_CALL?.toLowerCase() === 'true',
    // TODO: Remove this feature flag once the feature is established.
    trustedForDelegateCallContractsList:
      process.env.FF_TRUSTED_FOR_DELEGATE_CALL_CONTRACTS_LIST?.toLowerCase() ===
      'true',
    filterValueParsing:
      process.env.FF_FILTER_VALUE_PARSING?.toLowerCase() === 'true',
    vaultTransactionsMapping:
      process.env.FF_VAULT_TRANSACTIONS_MAPPING?.toLowerCase() === 'true',
    lifiTransactionsMapping:
      process.env.FF_LIFITRANSACTIONS_MAPPING?.toLowerCase() === 'true',
    cacheInFlightRequests:
      process.env.HTTP_CLIENT_CACHE_IN_FLIGHT_REQUESTS?.toLowerCase() ===
      'true',
    spaceAuditLog: process.env.FF_SPACE_AUDIT_LOG?.toLowerCase() === 'true',
    // Owner: Workspace 2FA (WA-2725). Gates step-up enforcement so the gateway
    // can ship ahead of the clients that turn a 403 `elevation_required` into a
    // step-up round-trip. Remove the flag, and the branch in `ElevationGuard`,
    // once the wallet-monorepo work (WA-2726) has shipped everywhere.
    mfaStepUp: process.env.FF_MFA_STEP_UP?.toLowerCase() === 'true',
    // Owner: Copilot plan gating (PLA-1964). Temporary disable of Core's
    // recipient-check and counterparty-analysis while the plan-gated Space
    // endpoints take over; the ticket does not yet set a removal condition
    // for the flag or `SafeShieldCoreGatingGuard` — see PLA-1964 for status.
    safeShieldCoreDisabled:
      process.env.FF_SAFE_SHIELD_CORE_DISABLED?.toLowerCase() === 'true',
    // Safe Labs: remove after the KMS-backed payer rollout is complete.
    safenet: process.env.FF_SAFENET?.toLowerCase() === 'true',
    // Hides every SafePolicyGuard policy from the active and pending policy
    // endpoints while the guard flow is unreleased.
    guardPolicies: process.env.FF_GUARD_POLICIES?.toLowerCase() === 'true',
    // Owner: Workspace Reports. Loads MonthEndCaptureModule. Remove the flag
    // after the first complete month end in production.
    monthEndCapture: process.env.FF_MONTH_END_CAPTURE?.toLowerCase() === 'true',
    // Owner: Workspace Reports. Loads ReportsModule. Remove the flag after the
    // Reports page is released to all users.
    workspaceReports:
      process.env.FF_WORKSPACE_REPORTS?.toLowerCase() === 'true',
  },
  httpClient: {
    // Timeout in milliseconds to be used for the HTTP client.
    // A value of 0 disables the timeout.
    requestTimeout: Number.parseInt(
      process.env.HTTP_CLIENT_REQUEST_TIMEOUT_MILLISECONDS ?? `${5_000}`,
      10,
    ),
    ownersTimeout: Number.parseInt(
      process.env.HTTP_CLIENT_REQUEST_TIMEOUT_MILLISECONDS_OWNERS ?? `${5_000}`,
      10,
    ),
  },
  httpServer: {
    // Maximum inbound request body size, applied to the JSON and urlencoded
    // parsers. A bare number is interpreted as bytes; a string accepts an
    // optional unit suffix (b, kb, mb, gb, tb, pb — case-insensitive), e.g.
    // '1mb'. Parsed by `parseBodyLimit` in `src/app.provider.ts`.
    bodyLimit: process.env.HTTP_SERVER_BODY_LIMIT ?? '1mb',
    // Fastify `trustProxy` value: resolves request.ip from the
    // X-Forwarded-For header set by upstream proxies instead of the direct
    // socket address. A comma-separated list of trusted subnets/presets; "0"
    // disables it and integer hop counts are rejected by `parseTrustProxy`.
    // `||` (not `??`) so an empty value falls back to the default rather than
    // disabling it.
    // https://fastify.dev/docs/latest/Reference/Server/#trustproxy
    trustProxy: process.env.HTTP_SERVER_TRUST_PROXY || 'loopback, uniquelocal',
  },
  undici: {
    // Maximum number of connections per origin. Defaults to 100.
    connections: Number.parseInt(
      process.env.UNDICI_CONNECTIONS ?? `${100}`,
      10,
    ),
    // Number of requests to pipeline. Defaults to 1 (no pipelining).
    pipelining: Number.parseInt(process.env.UNDICI_PIPELINING ?? `${1}`, 10),
    // Timeout for socket connection in milliseconds. Defaults to 10000 (10 seconds).
    connectTimeout: Number.parseInt(
      process.env.UNDICI_CONNECT_TIMEOUT_MILLISECONDS ?? `${10_000}`,
      10,
    ),
    // Time of inactivity on socket in milliseconds before closing. Defaults to 30000 (30 seconds).
    keepAliveTimeout: Number.parseInt(
      process.env.UNDICI_KEEP_ALIVE_TIMEOUT_MILLISECONDS ?? `${30_000}`,
      10,
    ),
    // Maximum time to keep a connection alive in milliseconds. Defaults to 600000 (600 seconds / 10 minutes).
    keepAliveMaxTimeout: Number.parseInt(
      process.env.UNDICI_KEEP_ALIVE_MAX_TIMEOUT_MILLISECONDS ?? `${600_000}`,
      10,
    ),
  },
  circuitBreaker: {
    // Whether the circuit breaker is enabled
    enabled: process.env.CIRCUIT_BREAKER_ENABLED?.toLowerCase() !== 'false',
    // Number of failures to open the circuit, and consecutive successes to close it
    threshold: Number.parseInt(
      process.env.CIRCUIT_BREAKER_THRESHOLD ?? `${10}`,
      10,
    ),
    // Time in milliseconds to wait before attempting to close the circuit (timeout period)
    timeout: Number.parseInt(
      process.env.CIRCUIT_BREAKER_TIMEOUT ?? `${30_000}`,
      10,
    ), // 30 seconds
    // Time window in milliseconds for tracking failures
    rollingWindow: Number.parseInt(
      process.env.CIRCUIT_BREAKER_ROLLING_WINDOW ?? `${60_000}`,
      10,
    ), // 60 seconds
    // Percentage of threshold used in HALF_OPEN state (0–100). The resulting
    // count is both the number of failures that re-open the circuit and the
    // maximum number of probe requests allowed in flight at once.
    halfOpenFailureRateThreshold: Number.parseInt(
      process.env.CIRCUIT_BREAKER_HALF_OPEN_FAILURE_RATE_THRESHOLD ?? `${30}`,
      10,
    ),
  },
  jwt: {
    issuer: process.env.JWT_ISSUER,
    secret: process.env.JWT_SECRET,
  },
  entitlements: {
    // When enforcement goes live; workspaces created before it predate it.
    enforcementStartsAt: parseEnforcementStartsAt(
      process.env.ENTITLEMENTS_ENFORCEMENT_STARTS_AT,
    ),
    // When pre-enforcement workspaces stop being offered the legacy grace.
    gracePeriodClaimEndsAt: parseGracePeriodClaimEndsAt(
      process.env.ENTITLEMENTS_GRACE_PERIOD_CLAIM_ENDS_AT,
    ),
  },
  authService: {
    // A safe-auth-service run locally: the provision endpoint is not served
    // outside the cluster, so no shared environment can be the default.
    baseUri: process.env.SAFE_AUTH_SERVICE_BASE_URI || 'http://localhost:8000',
    provision: {
      kms: {
        keyId: process.env.SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_KEY_ID,
        webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE,
        connectionTimeoutMs: Number.parseInt(
          process.env
            .SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_CONNECTION_TIMEOUT_MS ??
            `${2_000}`,
          10,
        ),
        requestTimeoutMs: Number.parseInt(
          process.env.SAFE_AUTH_SERVICE_PROVISION_JWT_KMS_REQUEST_TIMEOUT_MS ??
            `${5_000}`,
          10,
        ),
      },
      // Local development only, where there is no KMS.
      privateKey:
        process.env.SAFE_AUTH_SERVICE_PROVISION_JWT_PRIVATE_KEY?.replace(
          /\\n/g,
          '\n',
        ),
    },
  },
  billing: {
    baseUri:
      process.env.SAFE_BILLING_SERVICE_BASE_URI ||
      'https://safe-billing-service.staging.5afe.dev',
    apiToken: process.env.SAFE_BILLING_SERVICE_API_TOKEN,
    requestTimeout: Number.parseInt(
      process.env.SAFE_BILLING_SERVICE_REQUEST_TIMEOUT_MILLISECONDS ?? '5000',
      10,
    ),
    // ES256 service-to-service auth for incoming billing-service webhooks.
    // The CGW verifies tokens against its own public key (no JWKS); the
    // private key lives only in the provisioning CLI, not the running app.
    webhook: {
      // PEM keys provided via env often arrive with escaped newlines.
      publicKey: process.env.BILLING_WEBHOOK_JWT_PUBLIC_KEY?.replace(
        /\\n/g,
        '\n',
      ),
      // The CGW's own identifier — a self-issued token uses it as both `iss` and `aud`.
      issuer: process.env.BILLING_WEBHOOK_JWT_ISSUER ?? 'safe-client-gateway',
      // Optional: sign bearer tokens via an asymmetric KMS key (ECC_NIST_P256)
      // instead of a local private key. Consumed only by the provisioning CLI;
      // the running app never signs (it verifies offline with the public key).
      kms: {
        keyId: process.env.BILLING_WEBHOOK_JWT_KMS_KEY_ID,
        // Region + credentials are resolved by the AWS SDK's default chain
        // (AWS_REGION, env keys, shared profile, SSO). In EKS, IRSA provides
        // pod credentials via the web identity token file.
        webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE,
      },
    },
  },
  locking: {
    eligibility: {
      fingerprintEncryptionKey: process.env.FINGERPRINT_ENCRYPTION_KEY,
      nonEligibleCountryCodes:
        process.env.FINGERPRINT_NON_ELIGIBLE_COUNTRY_CODES?.split(',') ?? [
          'US',
        ],
    },
  },
  log: {
    level: process.env.LOG_LEVEL || 'debug',
    silent: process.env.LOG_SILENT?.toLowerCase() === 'true',
    prettyColorize: process.env.LOG_PRETTY_COLORIZE?.toLowerCase() === 'true',
  },
  owners: {
    // SAFE_CONFIG_UPDATED and SAFE_CREATED events clear it; the TTL bounds what they miss, such as a reorg
    ownersTtlSeconds: Number.parseInt(
      process.env.OWNERS_TTL_SECONDS ?? `${60}`,
      10,
    ),
  },
  mappings: {
    imitation: {
      lookupDistance: Number.parseInt(
        process.env.IMITATION_LOOKUP_DISTANCE ?? `${3}`,
        10,
      ),
      prefixLength: Number.parseInt(
        process.env.IMITATION_PREFIX_LENGTH ?? `${3}`,
        10,
      ),
      suffixLength: Number.parseInt(
        process.env.IMITATION_SUFFIX_LENGTH ?? `${4}`,
        10,
      ),
      // Note: due to high value formatted token values, we use bigint
      // This means the value tolerance can only be an integer
      valueTolerance: BigInt(process.env.IMITATION_VALUE_TOLERANCE ?? 1),
      echoLimit: BigInt(process.env.IMITATION_ECHO_LIMIT ?? `${10}`),
    },
    history: {
      maxNestedTransfers: Number.parseInt(
        process.env.MAX_NESTED_TRANSFERS ?? `${100}`,
        10,
      ),
    },
    transactionData: {
      maxTokenInfoIndexSize: Number.parseInt(
        process.env.MAX_TOKEN_INFO ?? `${100}`,
        10,
      ),
    },
    safe: {
      maxOverviews: Number.parseInt(
        process.env.MAX_SAFE_OVERVIEWS ?? `${10}`,
        10,
      ),
    },
  },
  pushNotifications: {
    baseUri:
      process.env.PUSH_NOTIFICATIONS_API_BASE_URI ||
      'https://fcm.googleapis.com/v1/projects',
    project: process.env.PUSH_NOTIFICATIONS_API_PROJECT,
    serviceAccount: {
      clientEmail:
        process.env.PUSH_NOTIFICATIONS_API_SERVICE_ACCOUNT_CLIENT_EMAIL,
      privateKey:
        process.env.PUSH_NOTIFICATIONS_API_SERVICE_ACCOUNT_PRIVATE_KEY,
    },
    getSubscribersBySafeTtlMilliseconds: +(
      process.env.PUSH_NOTIFICATIONS_GET_SUBSCRIBERS_BY_SAFE_TTL_MILLISECONDS ||
      60 * 1_000
    ),
    oauth2TokenTtlBufferInSeconds: Number.parseInt(
      process.env.PUSH_NOTIFICATIONS_API_OAUTH2_TOKEN_TTL_BUFFER_IN_SECONDS ??
        `${120}`,
      10,
    ),
    queue: {
      removeOnComplete: {
        age: Number.parseInt(
          process.env.PUSH_NOTIFICATION_QUEUE_REMOVE_ON_COMPLETE_AGE ??
            `${3600}`,
          10,
        ),
        count: Number.parseInt(
          process.env.PUSH_NOTIFICATION_QUEUE_REMOVE_ON_COMPLETE_COUNT ??
            `${5000}`,
          10,
        ),
      },
      removeOnFail: {
        age: Number.parseInt(
          process.env.PUSH_NOTIFICATION_QUEUE_REMOVE_ON_FAIL_AGE ?? `${43200}`,
          10,
        ),
        count: Number.parseInt(
          process.env.PUSH_NOTIFICATION_QUEUE_REMOVE_ON_FAIL_COUNT ?? `${500}`,
          10,
        ),
      },
      backoff: {
        type: process.env.PUSH_NOTIFICATION_QUEUE_BACKOFF_TYPE || 'exponential',
        delay: Number.parseInt(
          process.env.PUSH_NOTIFICATION_QUEUE_BACKOFF_DELAY ?? `${1000}`,
          10,
        ),
      },
      attempts: Number.parseInt(
        process.env.PUSH_NOTIFICATION_QUEUE_ATTEMPTS ?? `${3}`,
        10,
      ),
      concurrency: Number.parseInt(
        process.env.PUSH_NOTIFICATION_QUEUE_CONCURRENCY ?? `${5}`,
        10,
      ),
    },
  },
  redis: {
    user: process.env.REDIS_USER,
    pass: process.env.REDIS_PASS,
    host: process.env.REDIS_HOST || 'localhost',
    port: process.env.REDIS_PORT || '6379',
    disableOfflineQueue:
      process.env.REDIS_DISABLE_OFFLINE_QUEUE?.toString() === 'true',
    connectTimeout: process.env.REDIS_CONNECT_TIMEOUT || 10_000,
    keepAlive: process.env.REDIS_KEEP_ALIVE || 30_000,
  },
  relay: {
    baseUri:
      process.env.RELAY_PROVIDER_API_BASE_URI ||
      'https://v1.orchestrator.rhinestone.dev',
    limit: Number.parseInt(process.env.RELAY_THROTTLE_LIMIT ?? `${5}`, 10),
    ttlSeconds: Number.parseInt(
      process.env.RELAY_THROTTLE_TTL_SECONDS ?? `${60 * 60 * 24}`,
      10,
    ),
    // Rhinestone uses a single project-level API key across all chains.
    apiKey: process.env.RELAY_PROVIDER_API_KEY,
    noFeeCampaign: {
      // Key is the chainId
      1: {
        startsAtTimeStamp: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_MAINNET_START_TIMESTAMP ?? `${0}`,
          10,
        ),
        endsAtTimeStamp: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_MAINNET_END_TIMESTAMP ?? `${0}`,
          10,
        ),
        maxGasLimit: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_MAINNET_MAX_GAS_LIMIT ?? `${0}`,
          10,
        ),
        safeTokenAddress:
          process.env.RELAY_NO_FEE_CAMPAIGN_MAINNET_SAFE_TOKEN_ADDRESS,
        relayRules:
          parseRelayRules(
            process.env.RELAY_NO_FEE_CAMPAIGN_MAINNET_RELAY_RULES,
          ) ?? [],
      },
      11155111: {
        startsAtTimeStamp: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_SEPOLIA_START_TIMESTAMP ?? `${0}`,
          10,
        ),
        endsAtTimeStamp: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_SEPOLIA_END_TIMESTAMP ?? `${0}`,
          10,
        ),
        maxGasLimit: Number.parseInt(
          process.env.RELAY_NO_FEE_CAMPAIGN_SEPOLIA_MAX_GAS_LIMIT ?? `${0}`,
          10,
        ),
        safeTokenAddress:
          process.env.RELAY_NO_FEE_CAMPAIGN_SEPOLIA_SAFE_TOKEN_ADDRESS,
        relayRules:
          parseRelayRules(
            process.env.RELAY_NO_FEE_CAMPAIGN_SEPOLIA_RELAY_RULES,
          ) ?? [],
      },
    },
    // Relays the gateway pays for: the daily limit and the no-fee campaign.
    sponsorship: {
      // Stays on unless explicitly set to `false`; turning it off leaves relays
      // the Safe pays for untouched.
      enabled: process.env.RELAY_SPONSORSHIP_ENABLED !== 'false',
      // Sponsored relays per chain per window, across every address.
      chainCap: Number.parseInt(
        process.env.RELAY_SPONSORSHIP_CHAIN_CAP ?? `${1_000}`,
        10,
      ),
      chainCapWindowSeconds: Number.parseInt(
        process.env.RELAY_SPONSORSHIP_CHAIN_CAP_WINDOW_SECONDS ??
          `${60 * 60 * 24}`,
        10,
      ),
      chainCapWarningPercent: Number.parseInt(
        process.env.RELAY_SPONSORSHIP_CHAIN_CAP_WARNING_PERCENT ?? `${80}`,
        10,
      ),
    },
    fee: {
      baseUri: process.env.FEE_SERVICE_BASE_URI,
      feePreviewTtlSeconds: Number.parseInt(
        process.env.RELAY_FEE_PREVIEW_TTL_SECONDS ?? `${10}`,
        10,
      ),
    },
  },
  safeQueueService: {
    baseUri:
      process.env.SAFE_QUEUE_SERVICE_BASE_URI ||
      'https://api.safe.global/queue',
    useVpcUrl:
      process.env.USE_SAFE_QUEUE_SERVICE_VPC_URL?.toLowerCase() === 'true',
    apiKey: process.env.SAFE_QUEUE_SERVICE_API_KEY,
  },
  safeConfig: {
    baseUri:
      process.env.SAFE_CONFIG_BASE_URI || 'https://safe-config.safe.global/',
    chains: {
      maxSequentialPages: Number.parseInt(
        process.env.SAFE_CONFIG_CHAINS_MAX_SEQUENTIAL_PAGES ?? `${3}`,
        10,
      ),
    },
    safes: {
      maxSequentialPages: Number.parseInt(
        process.env.SAFE_CONFIG_SAFES_MAX_SEQUENTIAL_PAGES ?? `${10}`,
        10,
      ),
    },
    cgwServiceKey: process.env.SAFE_CONFIG_CGW_KEY || 'CGW',
  },
  policies: {
    /** How many delayed configuration requests CGW stores per Safe and Space. */
    maxConfigurationRequestsPerSpaceSafe: Number.parseInt(
      process.env.POLICIES_MAX_CONFIGURATION_REQUESTS_PER_SPACE_SAFE ??
        `${100}`,
      10,
    ),
    /** How long after an execution the policy indexer may still lag behind it. */
    indexerLagSeconds: Number.parseInt(
      process.env.POLICIES_INDEXER_LAG_SECONDS ?? `${300}`,
      10,
    ),
    indexer: {
      baseUri: process.env.POLICY_INDEXER_BASE_URI || 'POLICY_INDEXER_BASE_URI',
      apiKey: process.env.POLICY_INDEXER_API_KEY,
    },
    batchSize: Number.parseInt(process.env.POLICY_BATCH_SIZE ?? `${1}`, 10),
  },
  safeDataDecoder: {
    baseUri:
      process.env.SAFE_DATA_DECODER_BASE_URI ||
      'https://safe-decoder.safe.global',
  },
  safeTransaction: {
    useVpcUrl: process.env.USE_TX_SERVICE_VPC_URL?.toLowerCase() === 'true',
    apiKey: process.env.TX_SERVICE_API_KEY,
  },
  safenet: {
    consensusAddress: process.env.SAFENET_CONSENSUS_ADDRESS,
    oracleAddress: process.env.SAFENET_ORACLE_ADDRESS,
    rpcUri: process.env.SAFENET_RPC_URI,
    payer: {
      safeAddress: process.env.SAFENET_PAYER_SAFE_ADDRESS,
      kms: {
        keyId: process.env.SAFENET_PAYER_KMS_KEY_ID,
        webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE,
        // A hung KMS call would hold the only safenet-checks queue slot, so every call is bounded.
        connectionTimeoutMs: Number.parseInt(
          process.env.SAFENET_PAYER_KMS_CONNECTION_TIMEOUT_MS ?? `${5_000}`,
          10,
        ),
        requestTimeoutMs: Number.parseInt(
          process.env.SAFENET_PAYER_KMS_REQUEST_TIMEOUT_MS ?? `${10_000}`,
          10,
        ),
      },
    },
    pollIntervalMs: Number.parseInt(
      process.env.SAFENET_POLL_INTERVAL_MS ?? `${1_000}`,
      10,
    ),
    pollTimeoutMs: Number.parseInt(
      process.env.SAFENET_POLL_TIMEOUT_MS ?? `${120_000}`,
      10,
    ),
    checksPerSpacePerDay: Number.parseInt(
      process.env.SAFENET_CHECKS_PER_SPACE_PER_DAY ?? '100',
      10,
    ),
    // The schema bounds the attempts to 1-10 and the retention ages to 30 days or more.
    queue: {
      attempts: Number.parseInt(
        process.env.SAFENET_CHECKS_QUEUE_ATTEMPTS ?? `${3}`,
        10,
      ),
      backoff: {
        type: process.env.SAFENET_CHECKS_QUEUE_BACKOFF_TYPE || 'exponential',
        delay: Number.parseInt(
          process.env.SAFENET_CHECKS_QUEUE_BACKOFF_DELAY ?? `${5_000}`,
          10,
        ),
      },
      removeOnComplete: {
        age: Number.parseInt(
          process.env.SAFENET_CHECKS_QUEUE_REMOVE_ON_COMPLETE_AGE ??
            `${30 * 24 * 60 * 60}`,
          10,
        ), // 30 days
      },
      removeOnFail: {
        age: Number.parseInt(
          process.env.SAFENET_CHECKS_QUEUE_REMOVE_ON_FAIL_AGE ??
            `${30 * 24 * 60 * 60}`,
          10,
        ), // 30 days
      },
    },
  },
  transactions: {
    statusIndexingGracePeriodMs: Number.parseInt(
      process.env.TRANSACTION_STATUS_INDEXING_GRACE_PERIOD_MS ?? `${60 * 1000}`,
      10,
    ),
  },
  tokens: {
    rateLimit: {
      max: Number.parseInt(process.env.TOKENS_RATE_LIMIT_MAX ?? `${60}`, 10),
      windowSeconds: Number.parseInt(
        process.env.TOKENS_RATE_LIMIT_WINDOW_SECONDS ?? `${60}`,
        10,
      ),
    },
  },
  safeWebApp: {
    baseUri: process.env.SAFE_WEB_APP_BASE_URI || 'https://app.safe.global',
  },
  spaces: {
    addressBooks: {
      maxItems: Number.parseInt(
        process.env.SPACES_MAX_ADDRESS_BOOK_ITEMS_PER_SPACE ?? `${500}`,
        10,
      ),
    },
    addressBookRequests: {
      maxPending: Number.parseInt(
        process.env.SPACES_MAX_PENDING_ADDRESS_BOOK_REQUESTS_PER_USER ??
          `${100}`,
        10,
      ),
    },
    maxSafesPerSpace: Number.parseInt(
      process.env.SPACES_MAX_SAFES_PER_SPACE ?? `${10}`,
      10,
    ),
    transactionQueue: {
      /** How many queue service pages the Space queue reads. */
      maxPages: Number.parseInt(
        process.env.SPACES_TRANSACTION_QUEUE_MAX_PAGES ?? `${5}`,
        10,
      ),
    },
    transactionNotes: {
      /** How long after writing it the author may delete a Workspace note. */
      deleteWindowSeconds: Number.parseInt(
        process.env.SPACES_TRANSACTION_NOTES_DELETE_WINDOW_SECONDS ?? `${600}`,
        10,
      ),
    },
    maxSpaceCreationsPerUser: Number.parseInt(
      process.env.MAX_SPACE_CREATIONS_PER_USER ?? `${3}`,
      10,
    ),
    maxInvites: Number.parseInt(process.env.SPACES_MAX_INVITES ?? `${50}`, 10),
    invite: {
      ttlMs: Number.parseInt(
        process.env.SPACES_INVITE_TTL_MS ?? `${7 * 24 * 60 * 60 * 1000}`,
        10,
      ),
      emails: {
        /** Invitation emails one Workspace may send per window. */
        maxPerWorkspace: Number.parseInt(
          process.env.SPACES_INVITE_EMAILS_MAX_PER_WORKSPACE ?? `${100}`,
          10,
        ),
        /** How long after an invitation email the same invitee is not emailed again. */
        cooldownSeconds: Number.parseInt(
          process.env.SPACES_INVITE_EMAILS_COOLDOWN_SECONDS ?? `${60}`,
          10,
        ),
        /** Invitation emails one invitee may receive from one Workspace per window. */
        maxPerInvitee: Number.parseInt(
          process.env.SPACES_INVITE_EMAILS_MAX_PER_INVITEE ?? `${5}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.SPACES_INVITE_EMAILS_WINDOW_SECONDS ?? `${24 * 60 * 60}`,
          10,
        ),
      },
    },
    rateLimit: {
      creation: {
        max: Number.parseInt(process.env.SPACES_RATE_LIMIT_MAX ?? `${10}`, 10),
        windowSeconds: Number.parseInt(
          process.env.SPACES_RATE_LIMIT_WINDOW_SECONDS ?? `${600}`,
          10,
        ),
      },
      addressBookUpsertion: {
        max: Number.parseInt(
          process.env.SPACES_ADDRESS_BOOK_RATE_LIMIT_MAX ?? `${500}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.SPACES_ADDRESS_BOOK_RATE_LIMIT_WINDOW_SECONDS ?? `${600}`,
          10,
        ),
      },
      addressBookRequestCreation: {
        max: Number.parseInt(
          process.env.SPACES_ADDRESS_BOOK_REQUESTS_RATE_LIMIT_MAX ?? `${100}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.SPACES_ADDRESS_BOOK_REQUESTS_RATE_LIMIT_WINDOW_SECONDS ??
            `${600}`,
          10,
        ),
      },
      transactionNotes: {
        max: Number.parseInt(
          process.env.SPACES_TRANSACTION_NOTES_RATE_LIMIT_MAX ?? `${100}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.SPACES_TRANSACTION_NOTES_RATE_LIMIT_WINDOW_SECONDS ??
            `${600}`,
          10,
        ),
      },
      invites: {
        max: Number.parseInt(
          process.env.SPACES_INVITE_RATE_LIMIT_MAX ?? `${20}`,
          10,
        ),
        windowSeconds: Number.parseInt(
          process.env.SPACES_INVITE_RATE_LIMIT_WINDOW_SECONDS ?? `${600}`,
          10,
        ),
      },
    },
  },
  // Field-level encryption via AWS KMS. Values are encrypted directly by
  // KMS, bound to their owner via the KMS encryption context; a KMS-wrapped
  // HMAC key computes blind indexes for lookups/uniqueness. Domain-free:
  // callers supply the context + field-id label (see KmsEncryptionService).
  encryption: {
    enabled: process.env.ENCRYPTION_ENABLED?.toLowerCase() === 'true',
    indexKey: process.env.ENCRYPTION_INDEX_KEY,
    kms: {
      keyId: process.env.AWS_KMS_ENCRYPTION_KEY_ID,
      accessKeyId: process.env.KMS_AWS_ACCESS_KEY_ID,
      secretAccessKey: process.env.KMS_AWS_SECRET_ACCESS_KEY,
      webIdentityTokenFile: process.env.KMS_AWS_WEB_IDENTITY_TOKEN_FILE,
    },
  },
  staking: {
    testnet: {
      baseUri:
        process.env.STAKING_TESTNET_API_BASE_URI ||
        'https://api.testnet.kiln.fi',
      apiKey: process.env.STAKING_TESTNET_API_KEY,
    },
    mainnet: {
      baseUri: process.env.STAKING_API_BASE_URI || 'https://api.kiln.fi',
      apiKey: process.env.STAKING_API_KEY,
    },
  },
  swaps: {
    // CoW Partner API URLs for different chains. The Partner API has the same
    // paths as the public api.cow.fi, with higher rate limits per API key.
    // See: https://github.com/cowprotocol/cow-sdk/blob/main/packages/order-book/src/api.ts
    api: {
      1: 'https://partners.cow.fi/mainnet',
      56: 'https://partners.cow.fi/bnb',
      100: 'https://partners.cow.fi/xdai',
      137: 'https://partners.cow.fi/polygon',
      8453: 'https://partners.cow.fi/base',
      232: 'https://partners.cow.fi/lens',
      42161: 'https://partners.cow.fi/arbitrum_one',
      43114: 'https://partners.cow.fi/avalanche',
      11155111: 'https://partners.cow.fi/sepolia',
      59144: 'https://partners.cow.fi/linea',
      9745: 'https://partners.cow.fi/plasma',
      57073: 'https://partners.cow.fi/ink',
      4663: 'https://partners.cow.fi/robinhood',
    },
    // Sent as the X-API-Key header. One key is valid for all chains.
    apiKey: process.env.SWAPS_API_KEY,
    explorerBaseUri:
      process.env.SWAPS_EXPLORER_URI || 'https://explorer.cow.fi/',
    // If set to true, it will restrict the Swap Feature to be used only
    // with Apps contained in allowedApps
    restrictApps: process.env.SWAPS_RESTRICT_APPS?.toLowerCase() === 'true',
    // The comma-separated collection of allowed CoW Swap Apps.
    // In order for this collection to take effect, restrictApps should be set to true
    // The app names should match the "App Code" of the metadata provided to CoW Swap.
    // See https://explorer.cow.fi/appdata?tab=encode
    allowedApps: process.env.SWAPS_ALLOWED_APPS?.split(',') || [],
    // Upper limit of parts we will request from CoW for TWAP orders, after
    // which we return base values for those orders
    // Note: 11 is the average number of parts, confirmed by CoW
    maxNumberOfParts: Number.parseInt(
      process.env.SWAPS_MAX_NUMBER_OF_PARTS ?? `${11}`,
      10,
    ),
    // A cancelled or expired CoW order can still become fulfilled while a
    // settlement is in flight, so it is cached only this long after validTo
    orderSettledAfterSeconds: Number.parseInt(
      process.env.SWAPS_ORDER_SETTLED_AFTER_SECONDS ?? `${10 * 60}`,
      10,
    ),
  },
  targetedMessaging: {
    fileStorage: {
      // The type of file storage to use. Defaults to 'local'.
      // Supported values: 'aws', 'local'
      type: process.env.TARGETED_MESSAGING_FILE_STORAGE_TYPE || 'local',
      aws: {
        // This will be ignored if the TARGETED_MESSAGING_FILE_STORAGE_TYPE is set to 'local'.
        // For reference, these environment variables should be present in the environment,
        // but they are not transferred to the memory/configuration file:
        // AWS_REGION
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        bucketName:
          process.env.AWS_STORAGE_BUCKET_NAME || 'safe-client-gateway',
        basePath: process.env.AWS_S3_BASE_PATH || 'assets/targeted-messaging',
      },
      local: {
        // This will be ignored if the TARGETED_MESSAGING_FILE_STORAGE_TYPE is set to 'aws'.
        baseDir:
          process.env.TARGETED_MESSAGING_LOCAL_BASE_DIR ||
          'assets/targeted-messaging',
      },
    },
  },
  csvExport: {
    fileStorage: {
      // The type of file storage to use. Defaults to 'local'.
      // Supported values: 'aws', 'local'
      type: process.env.CSV_EXPORT_FILE_STORAGE_TYPE || 'local',
      aws: {
        // This will be ignored if the CSV_EXPORT_FILE_STORAGE_TYPE is set to 'local'.
        // For reference, these environment variables should be present in the environment,
        // but they are not transferred to the memory/configuration file:
        // AWS_REGION
        accessKeyId: process.env.CSV_AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.CSV_AWS_SECRET_ACCESS_KEY,
        bucketName:
          process.env.CSV_AWS_STORAGE_BUCKET_NAME || 'safe-client-gateway',
        basePath: process.env.CSV_AWS_S3_BASE_PATH || 'assets/csv-export',
      },
      local: {
        // This will be ignored if the CSV_EXPORT_FILE_STORAGE_TYPE is set to 'aws'.
        baseDir: process.env.CSV_EXPORT_LOCAL_BASE_DIR || 'assets/csv-export',
      },
    },
    // The time-to-live (TTL) for the signed URLs generated for CSV exports.
    // Defaults to 3600 seconds (1 hour).
    signedUrlTtlSeconds: Number.parseInt(
      process.env.CSV_EXPORT_SIGNED_URL_TTL_SECONDS ?? `${60 * 60}`,
      10,
    ),
    // BullMq queue configuration for CSV exports.
    queue: {
      removeOnComplete: {
        age: Number.parseInt(
          process.env.CSV_EXPORT_QUEUE_REMOVE_ON_COMPLETE_AGE ?? `${86400}`,
          10,
        ), // 24 hours
        count: Number.parseInt(
          process.env.CSV_EXPORT_QUEUE_REMOVE_ON_COMPLETE_COUNT ?? `${1000}`,
          10,
        ), // last 1000
      },
      removeOnFail: {
        age: Number.parseInt(
          process.env.CSV_EXPORT_QUEUE_REMOVE_ON_FAIL_AGE ?? `${43200}`,
          10,
        ), // 12 hours
        count: Number.parseInt(
          process.env.CSV_EXPORT_QUEUE_REMOVE_ON_FAIL_COUNT ?? `${100}`,
          10,
        ), // last 100
      },
      backoff: {
        type: process.env.CSV_EXPORT_QUEUE_BACKOFF_TYPE || 'exponential',
        delay: Number.parseInt(
          process.env.CSV_EXPORT_QUEUE_BACKOFF_DELAY ?? `${2000}`,
          10,
        ), // 2 seconds
      },
      attempts: Number.parseInt(
        process.env.CSV_EXPORT_QUEUE_ATTEMPTS ?? `${3}`,
        10,
      ),
      concurrency: Number.parseInt(
        process.env.CSV_EXPORT_QUEUE_CONCURRENCY ?? `${3}`,
        10,
      ),
    },
  },
  safeShield: {
    threatAnalysis: {
      blockaid: {
        apiKey: process.env.BLOCKAID_CLIENT_API_KEY,
      },
    },
    maliciousAddressScan: {
      timeoutMs: Number.parseInt(
        process.env.MALICIOUS_ADDRESS_SCAN_TIMEOUT_MS ?? `${1500}`,
        10,
      ),
      maxBatchSize: Number.parseInt(
        process.env.MALICIOUS_ADDRESS_SCAN_MAX_BATCH_SIZE ?? `${100}`,
        10,
      ),
      cacheTtlSeconds: Number.parseInt(
        process.env.MALICIOUS_ADDRESS_SCAN_CACHE_TTL_SECONDS ?? `${300}`,
        10,
      ),
    },
  },
  etherscan: {
    baseUri:
      process.env.ETHERSCAN_BASE_URI || 'https://api.etherscan.io/v2/api',
    apiKey: process.env.ETHERSCAN_API_KEY,
    gasPriceCacheTtlSeconds: Number.parseInt(
      process.env.ETHERSCAN_GAS_PRICE_CACHE_TTL_SECONDS ?? `${10}`,
      10,
    ),
  },
  captcha: {
    enabled: process.env.CAPTCHA_ENABLED?.toLowerCase() === 'true',
    secretKey: process.env.CAPTCHA_SECRET_KEY,
  },
});

// An Invalid Date here would read as "enforcement off, grace for everyone",
// so it fails loudly instead. RootConfigurationSchema does not cover this:
// configuration.validator skips validation entirely under NODE_ENV=test.
const parseEnforcementStartsAt = (envValue: string | undefined): Date => {
  const startsAt = new Date(envValue ?? '2099-01-01T00:00:00Z');
  if (Number.isNaN(startsAt.getTime())) {
    throw Error('ENTITLEMENTS_ENFORCEMENT_STARTS_AT is not a valid date');
  }
  return startsAt;
};

// 60 days after enforcement started in production (2026-10-06T12:30:00Z).
const DEFAULT_GRACE_PERIOD_CLAIM_ENDS_AT = '2026-12-05T12:30:00Z';

// Unset or invalid falls back to the default: an Invalid Date would close the window.
const parseGracePeriodClaimEndsAt = (envValue: string | undefined): Date => {
  const endsAt = new Date(envValue ?? DEFAULT_GRACE_PERIOD_CLAIM_ENDS_AT);
  if (Number.isNaN(endsAt.getTime())) {
    return new Date(DEFAULT_GRACE_PERIOD_CLAIM_ENDS_AT);
  }
  return endsAt;
};

// Helper function to parse relay rules from environment variable
const parseRelayRules = (
  envValue: string | undefined,
): RelayRules | undefined => {
  if (!envValue) {
    return undefined;
  }

  const parsed = JSON.parse(envValue) as RelayRules;
  parsed.every(
    (rule) =>
      typeof rule === 'object' &&
      rule !== null &&
      typeof rule.balanceMin === 'string' &&
      typeof rule.balanceMax === 'string' &&
      typeof rule.limit === 'number' &&
      BigInt(rule.balanceMin) >= 0 &&
      BigInt(rule.balanceMax) >= BigInt(rule.balanceMin) &&
      rule.limit >= 0,
  );
  return parsed;
};
