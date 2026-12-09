// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import type configuration from '#/config/entities/configuration';

export default (): ReturnType<typeof configuration> => ({
  about: {
    name: faker.word.words(),
    version: faker.system.semver(),
    buildNumber: faker.string.numeric(),
  },
  amqp: {
    url: faker.internet.url({ appendSlash: false }),
    exchange: { name: faker.string.sample() },
    queue: faker.string.sample(),
    prefetch: faker.number.int(),
    heartbeatIntervalInSeconds: 60,
    reconnectTimeInSeconds: 5,
  },
  application: {
    isProduction: faker.datatype.boolean(),
    isDevelopment: faker.datatype.boolean(),
    runMigrations: true,
    port: faker.internet.port().toString(),
    host: process.env.APPLICATION_HOST || '0.0.0.0',
    allowCors: faker.datatype.boolean(),
  },
  auth: {
    token: faker.string.hexadecimal({ length: 32 }),
    nonceTtlSeconds: faker.number.int(),
    maxValidityPeriodSeconds: faker.number.int({ min: 1, max: 60 * 1_000 }),
    clockSkewSeconds: faker.number.int({ min: 1, max: 30 }),
    stateTtlMs: faker.number.int({ min: 60_000, max: 600_000 }),
    elevationWindowSeconds: faker.number.int({ min: 60, max: 1_800 }),
    postLoginRedirectUri: faker.internet.url(),
    allowedRedirectDomain: undefined,
    allowedSiweDomains: [],
    auth0: {
      domain: faker.internet.domainName(),
      clientId: faker.string.uuid(),
      clientSecret: faker.string.uuid(),
      redirectUri: faker.internet.url(),
      audience: faker.internet.url({ appendSlash: false }),
      scope: 'openid email',
      jwksCacheMaxAgeMs: faker.number.int({ min: 60_000, max: 3_600_000 }),
      jwksCooldownMs: faker.number.int({ min: 1_000, max: 60_000 }),
      managementApiTokenTtlBufferInSeconds: faker.number.int({
        min: 30,
        max: 120,
      }),
    },
    rateLimit: {
      max: faker.number.int({ min: 100, max: 200 }),
      windowSeconds: faker.number.int({ min: 100, max: 200 }),
    },
  },
  balances: {
    providers: {
      safe: {
        prices: {
          baseUri: faker.internet.url({ appendSlash: false }),
          apiKey: faker.string.hexadecimal({ length: 32 }),
          pricesTtlSeconds: faker.number.int(),
          nativeCoinPricesTtlSeconds: faker.number.int(),
          notFoundPriceTtlSeconds: faker.number.int(),
          highRefreshRateTokens: [],
          highRefreshRateTokensTtlSeconds: faker.number.int(),
        },
      },
      zerion: {
        apiKey: faker.string.hexadecimal({ length: 32 }),
        assetsApiKey: faker.string.hexadecimal({ length: 32 }),
        baseUri: faker.internet.url({ appendSlash: false }),
        currencies: Array.from(
          new Set([
            ...Array.from(
              { length: faker.number.int({ min: 2, max: 5 }) },
              () => faker.finance.currencyCode(),
            ),
            'BTC',
            'ETH',
            'EUR',
            'USD',
          ]),
        ),
        limitPeriodSeconds: faker.number.int({ min: 1, max: 10 }),
        // High enough that the shared budget stays inert in app-boot tests;
        // rate-limit specs override these with their own small values.
        limitCalls: faker.number.int({ min: 1000, max: 100000 }),
        perAddressLimitPeriodSeconds: faker.number.int({ min: 1, max: 10 }),
        // Disabled by default (matches the production default).
        perAddressLimitCalls: 0,
        walletPortfolioTtlSeconds: faker.number.int({
          min: 60,
          max: 3600,
        }),
      },
    },
  },
  monthEndCapture: {
    zerionRequestsPerSecond: faker.number.int({ min: 100, max: 1_000 }),
    queue: {
      removeOnComplete: { age: faker.number.int({ min: 1, max: 86_400 }) },
      removeOnFail: { age: faker.number.int({ min: 1, max: 86_400 }) },
      attempts: faker.number.int({ min: 1, max: 3 }),
      backoff: {
        type: 'exponential',
        delay: faker.number.int({ min: 0, max: 2_000 }),
      },
    },
  },
  reports: {
    rateLimit: {
      max: faker.number.int({ min: 100, max: 1_000 }),
      windowSeconds: faker.number.int({ min: 10, max: 60 }),
    },
    live: {
      maxConcurrentRequests: faker.number.int({ min: 1, max: 5 }),
    },
  },
  portfolio: {
    cache: {
      ttlSeconds: faker.number.int({ min: 10, max: 300 }),
      afterTransactionTtlSeconds: faker.number.int({ min: 60, max: 180 }),
    },
    filters: {
      dustThresholdUsd: faker.number.float({ min: 0.1, max: 10 }),
    },
    rateLimit: {
      max: faker.number.int({ min: 100, max: 200 }),
      windowSeconds: faker.number.int({ min: 100, max: 200 }),
    },
    summaries: {
      rateLimit: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
    },
    clear: {
      cooldownSeconds: faker.number.int({ min: 10, max: 60 }),
      recentClearSeconds: faker.number.int({ min: 10, max: 60 }),
      rateLimit: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
    },
  },
  tokenApprovals: {
    moralis: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.alphanumeric({ length: 32 }),
      chains: {
        '1': 'eth',
        '137': 'polygon',
        '11155111': 'sepolia',
      },
      pageSize: faker.number.int({ min: 10, max: 100 }),
      maxPages: faker.number.int({ min: 2, max: 5 }),
      timeoutMilliseconds: faker.number.int({ min: 500, max: 2_000 }),
    },
    multicallAddress: faker.finance.ethereumAddress(),
    multicallBatchSize: faker.number.int({ min: 512, max: 4_096 }),
    isolatedReadBatchSize: faker.number.int({ min: 1, max: 20 }),
    rpcTimeoutMilliseconds: faker.number.int({ min: 500, max: 2_000 }),
    logoBatchSize: faker.number.int({ min: 1, max: 50 }),
    rateLimit: {
      max: faker.number.int({ min: 100, max: 200 }),
      windowSeconds: faker.number.int({ min: 100, max: 200 }),
    },
  },
  positions: {
    rateLimit: {
      max: faker.number.int({ min: 100, max: 200 }),
      windowSeconds: faker.number.int({ min: 100, max: 200 }),
    },
  },
  blockchain: {
    infura: {
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
  },
  bridge: {
    baseUri: faker.internet.url({ appendSlash: false }),
    apiKey: faker.string.hexadecimal({ length: 32 }),
  },
  contracts: {
    trustedForDelegateCall: {
      maxSequentialPages: faker.number.int({ min: 1, max: 5 }),
    },
  },
  db: {
    migrator: {
      executeMigrations: true,
      numberOfRetries: process.env.DB_TEST_MIGRATIONS_NUMBER_OF_RETRIES ?? 5,
      retryAfterMs: process.env.DB_TEST_MIGRATIONS_RETRY_AFTER_MS ?? 1000, // Milliseconds
    },
    orm: {
      autoLoadEntities: true,
      manualInitialization: true,
      migrationsRun: false,
      migrationsTableName: '_migrations',
      cache: false,
    },
    connection: {
      postgres: {
        schema: process.env.POSTGRES_SCHEMA || 'main',
        host: process.env.POSTGRES_TEST_HOST || 'localhost',
        port: process.env.POSTGRES_TEST_PORT || '5433',
        database: process.env.POSTGRES_TEST_DB || 'test-db',
        username: process.env.POSTGRES_TEST_USER || 'postgres',
        password: process.env.POSTGRES_TEST_PASSWORD || 'postgres',
        ssl: {
          enabled: true,
          requestCert: true,
          rejectUnauthorized: true,
          caPath:
            process.env.POSTGRES_SSL_CA_PATH || 'db_config/test/server.crt',
        },
      },
    },
  },
  earn: {
    testnet: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
    mainnet: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
  },
  email: {
    ses: {
      fromEmail: faker.internet.email(),
      fromName: faker.company.name(),
      configurationSet: faker.lorem.slug(),
      aws: {
        accessKeyId: 'dummy',
        secretAccessKey: 'dummy',
        webIdentityTokenFile: faker.system.filePath(),
      },
      queue: {
        removeOnComplete: {
          age: faker.number.int({ min: 0, max: 3600 }),
          count: faker.number.int({ min: 0, max: 1000 }),
        },
        removeOnFail: {
          age: faker.number.int({ min: 0, max: 86400 }),
          count: faker.number.int({ min: 0, max: 500 }),
        },
        backoff: {
          type: 'exponential',
          delay: faker.number.int({ min: 0, max: 5000 }),
        },
        attempts: faker.number.int({ min: 1, max: 3 }),
        concurrency: faker.number.int({ min: 1, max: 5 }),
      },
    },
  },
  entitlements: {
    enforcementStartsAt: faker.date.future(),
    gracePeriodClaimEndsAt: faker.date.future(),
  },
  expirationTimeInSeconds: {
    deviatePercent: faker.number.int({ min: 10, max: 20 }),
    default: faker.number.int(),
    rpc: faker.number.int(),
    safenetNonce: faker.number.int(),
    safenetDailyCheckCounter: faker.number.int(),
    hoodi: faker.number.int(),
    indexing: faker.number.int(),
    policyIndexer: faker.number.int({ min: 1, max: 60 }),
    staking: faker.number.int(),
    zerionPositions: faker.number.int(),
    tokenApprovals: faker.number.int({ min: 1, max: 60 }),
    billing: faker.number.int(),
    entitlements: faker.number.int(),
    decodedData: faker.number.int(),
    notFound: {
      default: faker.number.int(),
      contract: faker.number.int(),
      decodedData: faker.number.int(),
      token: faker.number.int(),
    },
  },
  httpServer: { bodyLimit: '1mb', trustProxy: 'loopback, uniquelocal' },
  features: {
    email: false,
    sesEmail: false,
    zerion: false,
    zerionTestnets: false,
    zerionPositions: false,
    safesPortfolioSnapshot: false,
    debugLogs: false,
    configHooksDebugLogs: false,
    auth: false,
    oidc_auth: false,
    billingService: false,
    users: false,
    hookHttpPostEvent: false,
    improvedAddressPoisoning: false,
    ownersMaliciousFilter: false,
    signatureVerification: {
      api: true,
      proposal: true,
    },
    hashVerification: {
      api: true,
      proposal: true,
    },
    messageVerification: true,
    ethSign: true,
    trustedDelegateCall: false,
    trustedForDelegateCallContractsList: false,
    filterValueParsing: false,
    vaultTransactionsMapping: false,
    lifiTransactionsMapping: false,
    cacheInFlightRequests: false,
    spaceAuditLog: true,
    mfaStepUp: true,
    safeShieldCoreDisabled: false,
    safenet: false,
    guardPolicies: true,
    tokenApprovals: false,
    monthEndCapture: false,
    workspaceReports: false,
  },
  httpClient: {
    requestTimeout: faker.number.int(),
    ownersTimeout: faker.number.int(),
  },
  undici: {
    connections: faker.number.int({ min: 1, max: 50 }),
    pipelining: faker.number.int({ min: 0, max: 10 }),
    connectTimeout: faker.number.int({ min: 1000, max: 30000 }),
    keepAliveTimeout: faker.number.int({ min: 1000, max: 10000 }),
    keepAliveMaxTimeout: faker.number.int({ min: 100000, max: 600000 }),
  },
  circuitBreaker: {
    enabled: true,
    threshold: faker.number.int({ min: 2, max: 5 }),
    timeout: faker.number.int({ min: 500, max: 2000 }),
    rollingWindow: faker.number.int({ min: 60_000, max: 300_000 }),
    halfOpenFailureRateThreshold: faker.number.int({ min: 10, max: 100 }),
  },
  locking: {
    eligibility: {
      fingerprintEncryptionKey: faker.string.uuid(),
      nonEligibleCountryCodes: faker.helpers.multiple(
        () => faker.location.countryCode(),
        { count: { min: 1, max: 5 } },
      ),
    },
  },
  jwt: {
    issuer: process.env.JWT_TEST_ISSUER || 'dummy-issuer',
    secret: process.env.JWT_TEST_SECRET || 'dummy-secret',
  },
  billing: {
    baseUri: faker.internet.url({ appendSlash: false }),
    apiToken: faker.string.alphanumeric(32),
    requestTimeout: faker.number.int({ min: 1000, max: 10_000 }),
    webhook: {
      // PEM keys provided via env often arrive with escaped newlines.
      publicKey: process.env.BILLING_WEBHOOK_JWT_PUBLIC_KEY?.replace(
        /\\n/g,
        '\n',
      ),
      issuer: process.env.BILLING_WEBHOOK_JWT_ISSUER ?? 'safe-client-gateway',
      kms: {
        keyId: process.env.BILLING_WEBHOOK_JWT_KMS_KEY_ID,
        webIdentityTokenFile: process.env.AWS_WEB_IDENTITY_TOKEN_FILE,
      },
    },
  },
  log: {
    level: 'debug',
    silent: process.env.LOG_SILENT?.toLowerCase() === 'true',
    prettyColorize: process.env.LOG_PRETTY_COLORIZE?.toLowerCase() === 'true',
  },
  mappings: {
    imitation: {
      lookupDistance: faker.number.int(),
      prefixLength: faker.number.int(),
      suffixLength: faker.number.int(),
      valueTolerance: faker.number.bigInt(),
      echoLimit: faker.number.bigInt(),
    },
    history: {
      maxNestedTransfers: faker.number.int({ min: 1, max: 5 }),
    },
    transactionData: {
      maxTokenInfoIndexSize: faker.number.int({ min: 1, max: 5 }),
    },
    safe: {
      maxOverviews: faker.number.int({ min: 1, max: 5 }),
    },
  },
  owners: {
    ownersTtlSeconds: faker.number.int(),
  },
  pushNotifications: {
    baseUri: faker.internet.url({ appendSlash: false }),
    project: faker.word.noun(),
    serviceAccount: {
      clientEmail: faker.internet.email(),
      privateKey: faker.string.alphanumeric(),
    },
    getSubscribersBySafeTtlMilliseconds: faker.number.int({ min: 1, max: 100 }),
    oauth2TokenTtlBufferInSeconds: faker.number.int({ min: 30, max: 100 }),
    queue: {
      removeOnComplete: {
        age: faker.number.int({ min: 0, max: 3600 }),
        count: faker.number.int({ min: 0, max: 5000 }),
      },
      removeOnFail: {
        age: faker.number.int({ min: 0, max: 43200 }),
        count: faker.number.int({ min: 0, max: 500 }),
      },
      backoff: {
        type: 'exponential',
        delay: faker.number.int({ min: 0, max: 1000 }),
      },
      attempts: faker.number.int({ min: 1, max: 3 }),
      concurrency: faker.number.int({ min: 1, max: 5 }),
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
    baseUri: faker.internet.url({ appendSlash: false }),
    limit: faker.number.int({ min: 1 }),
    ttlSeconds: faker.number.int(),
    apiKey: faker.string.hexadecimal({ length: 32 }),
    noFeeCampaign: {
      1: {
        startsAtTimeStamp: Date.now() / 1000 - 10_000,
        endsAtTimeStamp: Date.now() / 1000 + 1_000_000,
        safeTokenAddress: faker.finance.ethereumAddress(),
        maxGasLimit: faker.number.int({ min: 1 }),
        relayRules: [
          {
            balanceMin: BigInt(0),
            balanceMax: BigInt(100) * BigInt(10) ** BigInt(18) - BigInt(1),
            limit: 0,
          },
          {
            balanceMin: BigInt(100) * BigInt(10) ** BigInt(18),
            balanceMax: BigInt(1000) * BigInt(10) ** BigInt(18) - BigInt(1),
            limit: 1,
          },
          {
            balanceMin: BigInt(1000) * BigInt(10) ** BigInt(18),
            balanceMax: BigInt(10000) * BigInt(10) ** BigInt(18) - BigInt(1),
            limit: 10,
          },
          {
            balanceMin: BigInt(10000) * BigInt(10) ** BigInt(18),
            balanceMax:
              BigInt(Number.MAX_SAFE_INTEGER) * BigInt(10) ** BigInt(18),
            limit: 100,
          },
        ],
      },
      11155111: {
        startsAtTimeStamp: Date.now() / 1000 - 10_000,
        endsAtTimeStamp: Date.now() / 1000 + 1000_000,
        maxGasLimit: faker.number.int({ min: 1 }),
        safeTokenAddress: faker.finance.ethereumAddress(),
        relayRules: [
          {
            balanceMin: BigInt(0),
            balanceMax: BigInt(99) * BigInt(10) ** BigInt(18),
            limit: 0,
          },
          {
            balanceMin: BigInt(100) * BigInt(10) ** BigInt(18),
            balanceMax: BigInt(1000) * BigInt(10) ** BigInt(18) - BigInt(1),
            limit: 1,
          },
          {
            balanceMin: BigInt(1000) * BigInt(10) ** BigInt(18),
            balanceMax: BigInt(10000) * BigInt(10) ** BigInt(18) - BigInt(1),
            limit: 10,
          },
          {
            balanceMin: BigInt(10000) * BigInt(10) ** BigInt(18),
            balanceMax:
              BigInt(Number.MAX_SAFE_INTEGER) * BigInt(10) ** BigInt(18),
            limit: 100,
          },
        ],
      },
    },
    fee: {
      baseUri: faker.internet.url({ appendSlash: false }),
      feePreviewTtlSeconds: 60,
    },
  },
  safeQueueService: {
    baseUri: faker.internet.url({ appendSlash: false }),
    useVpcUrl: false,
    apiKey: faker.string.hexadecimal({ length: 32 }),
  },
  safeConfig: {
    baseUri: faker.internet.url({ appendSlash: false }),
    chains: {
      maxSequentialPages: faker.number.int(),
    },
    safes: {
      maxSequentialPages: faker.number.int(),
    },
    cgwServiceKey: 'CGW',
  },
  policies: {
    maxConfigurationRequestsPerSpaceSafe: faker.number.int({
      min: 1,
      max: 100,
    }),
    configurationRequestRetentionDays: faker.number.int({ min: 1, max: 60 }),
    indexerLagSeconds: faker.number.int({ min: 60, max: 600 }),
    indexer: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
    batchSize: faker.number.int({ min: 1, max: 10 }),
  },
  safeDataDecoder: {
    baseUri: faker.internet.url({ appendSlash: false }),
  },
  safeTransaction: {
    useVpcUrl: false,
    apiKey: faker.string.hexadecimal({ length: 32 }),
  },
  safenet: {
    consensusAddress: faker.finance.ethereumAddress(),
    oracleAddress: faker.finance.ethereumAddress(),
    rpcUri: faker.internet.url(),
    payer: {
      safeAddress: faker.finance.ethereumAddress(),
      kms: {
        keyId: faker.string.uuid(),
        webIdentityTokenFile: faker.system.filePath(),
        connectionTimeoutMs: faker.number.int({ min: 1, max: 5_000 }),
        requestTimeoutMs: faker.number.int({ min: 1, max: 10_000 }),
      },
    },
    pollIntervalMs: faker.number.int({ min: 1, max: 1000 }),
    pollTimeoutMs: faker.number.int({ min: 1000, max: 120_000 }),
    checksPerSpacePerDay: faker.number.int({ min: 1, max: 100 }),
    queue: {
      attempts: faker.number.int({ min: 1, max: 3 }),
      backoff: {
        type: 'exponential',
        delay: faker.number.int({ min: 0, max: 5000 }),
      },
      removeOnComplete: {
        age: faker.number.int({ min: 2_592_000, max: 5_184_000 }),
      },
      removeOnFail: {
        age: faker.number.int({ min: 2_592_000, max: 5_184_000 }),
      },
    },
  },
  transactions: {
    statusIndexingGracePeriodMs: faker.number.int({
      min: 60_000,
      max: 300_000,
    }),
  },
  tokens: {
    rateLimit: {
      max: faker.number.int({ min: 100, max: 200 }),
      windowSeconds: faker.number.int({ min: 100, max: 200 }),
    },
  },
  safeWebApp: {
    baseUri: faker.internet.url({ appendSlash: false }),
  },
  spaces: {
    addressBooks: {
      maxItems: faker.number.int({ min: 10, max: 20 }),
    },
    addressBookRequests: {
      maxPending: faker.number.int({ min: 10, max: 20 }),
    },
    maxSafesPerSpace: faker.number.int({ min: 5, max: 10 }),
    transactionQueue: {
      maxPages: faker.number.int({ min: 1, max: 5 }),
    },
    transactionNotes: {
      deleteWindowSeconds: faker.number.int({ min: 60, max: 3_600 }),
    },
    maxSpaceCreationsPerUser: faker.number.int({ min: 100, max: 200 }),
    maxInvites: faker.number.int({ min: 5, max: 10 }),
    invite: {
      ttlMs: faker.number.int({ min: 60_000, max: 7 * 24 * 60 * 60 * 1000 }),
    },
    rateLimit: {
      creation: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
      addressBookUpsertion: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
      addressBookRequestCreation: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
      transactionNotes: {
        max: faker.number.int({ min: 100, max: 200 }),
        windowSeconds: faker.number.int({ min: 100, max: 200 }),
      },
    },
  },
  encryption: {
    enabled: false,
    indexKey: undefined,
    kms: {
      keyId: undefined,
      accessKeyId: undefined,
      secretAccessKey: undefined,
      webIdentityTokenFile: undefined,
    },
  },
  staking: {
    testnet: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
    mainnet: {
      baseUri: faker.internet.url({ appendSlash: false }),
      apiKey: faker.string.hexadecimal({ length: 32 }),
    },
  },
  swaps: {
    api: {
      1: faker.internet.url({ appendSlash: false }),
      56: faker.internet.url({ appendSlash: false }),
      100: faker.internet.url({ appendSlash: false }),
      137: faker.internet.url({ appendSlash: false }),
      8453: faker.internet.url({ appendSlash: false }),
      232: faker.internet.url({ appendSlash: false }),
      42161: faker.internet.url({ appendSlash: false }),
      43114: faker.internet.url({ appendSlash: false }),
      11155111: faker.internet.url({ appendSlash: false }),
      59144: faker.internet.url({ appendSlash: false }),
      9745: faker.internet.url({ appendSlash: false }),
      57073: faker.internet.url({ appendSlash: false }),
      4663: faker.internet.url({ appendSlash: false }),
    },
    explorerBaseUri: faker.internet.url({ appendSlash: true }),
    restrictApps: false,
    allowedApps: [],
    maxNumberOfParts: faker.number.int(),
  },
  targetedMessaging: {
    fileStorage: {
      type: 'local',
      aws: {
        accessKeyId: 'dummy',
        secretAccessKey: 'dummy',
        bucketName: faker.string.alphanumeric(),
        basePath: faker.system.directoryPath(),
      },
      local: {
        baseDir: 'assets/targeted-messaging',
      },
    },
  },
  csvExport: {
    fileStorage: {
      type: 'local',
      aws: {
        accessKeyId: 'dummy',
        secretAccessKey: 'dummy',
        bucketName: faker.string.alphanumeric(),
        basePath: faker.system.directoryPath(),
      },
      local: {
        baseDir: 'assets/csv-export',
      },
    },
    signedUrlTtlSeconds: faker.number.int(),
    queue: {
      removeOnComplete: {
        age: faker.number.int({ min: 0, max: 10000 }),
        count: faker.number.int({ min: 0, max: 10 }),
      },
      removeOnFail: {
        age: faker.number.int({ min: 0, max: 10000 }),
        count: faker.number.int({ min: 0, max: 10 }),
      },
      backoff: {
        type: 'exponential',
        delay: faker.number.int({ min: 0, max: 2000 }),
      },
      attempts: faker.number.int({ min: 1, max: 3 }),
      concurrency: faker.number.int({ min: 1, max: 5 }),
    },
  },
  safeShield: {
    threatAnalysis: {
      blockaid: {
        apiKey: faker.string.hexadecimal({ length: 32 }),
      },
    },
    maliciousAddressScan: {
      timeoutMs: faker.number.int({ min: 100, max: 5000 }),
      maxBatchSize: faker.number.int({ min: 1, max: 100 }),
      cacheTtlSeconds: faker.number.int({ min: 1, max: 300 }),
    },
  },
  etherscan: {
    baseUri: faker.internet.url({ appendSlash: false }),
    apiKey: faker.string.hexadecimal({ length: 32 }),
    gasPriceCacheTtlSeconds: faker.number.int({ min: 1, max: 10 }),
  },
  captcha: {
    enabled: false,
    secretKey: '',
  },
});
