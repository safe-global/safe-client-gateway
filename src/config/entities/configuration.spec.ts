// SPDX-License-Identifier: FSL-1.1-MIT
import configuration from '#/config/entities/configuration';

describe('configuration - httpServer.trustProxy', () => {
  const ENV_KEY = 'HTTP_SERVER_TRUST_PROXY';
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  it('defaults to internal subnets when unset', () => {
    delete process.env[ENV_KEY];

    expect(configuration().httpServer.trustProxy).toBe('loopback, uniquelocal');
  });

  it('falls back to the default when set to an empty string', () => {
    // An empty value must fall back to the default, not disable trust.
    process.env[ENV_KEY] = '';

    expect(configuration().httpServer.trustProxy).toBe('loopback, uniquelocal');
  });

  it('uses the provided value when set', () => {
    process.env[ENV_KEY] = '10.0.0.0/8';

    expect(configuration().httpServer.trustProxy).toBe('10.0.0.0/8');
  });
});

describe('configuration - features.zerion', () => {
  const ENV_KEY = 'FF_ZERION_ENABLED';
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  it('defaults to false when unset', () => {
    delete process.env[ENV_KEY];

    expect(configuration().features.zerion).toBe(false);
  });

  it.each(['true', 'TRUE', 'True'])('is enabled when set to %s', (value) => {
    process.env[ENV_KEY] = value;

    expect(configuration().features.zerion).toBe(true);
  });

  it.each(['false', '0', '1,10,137'])('is disabled when set to %s', (value) => {
    process.env[ENV_KEY] = value;

    expect(configuration().features.zerion).toBe(false);
  });
});

describe('configuration - entitlements.enforcementStartsAt', () => {
  const ENV_KEY = 'ENTITLEMENTS_ENFORCEMENT_STARTS_AT';
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  it('defaults far into the future when unset', () => {
    delete process.env[ENV_KEY];

    expect(configuration().entitlements.enforcementStartsAt).toStrictEqual(
      new Date('2099-01-01T00:00:00Z'),
    );
  });

  it('parses the provided value into a Date', () => {
    process.env[ENV_KEY] = '2026-10-01T00:00:00Z';

    expect(configuration().entitlements.enforcementStartsAt).toStrictEqual(
      new Date('2026-10-01T00:00:00Z'),
    );
  });

  // An Invalid Date would silently disable enforcement and offer the legacy
  // grace to every workspace, so both failure directions are permissive.
  it.each(['the first of october', '2026-13-45T00:00:00Z', ''])(
    'throws when set to %s',
    (value) => {
      process.env[ENV_KEY] = value;

      expect(() => configuration()).toThrow(
        'ENTITLEMENTS_ENFORCEMENT_STARTS_AT is not a valid date',
      );
    },
  );
});

describe('configuration - entitlements.gracePeriodClaimEndsAt', () => {
  const ENV_KEY = 'ENTITLEMENTS_GRACE_PERIOD_CLAIM_ENDS_AT';
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  // Unlike enforcementStartsAt, this is rarely overridden, so a bad value
  // falls back instead of failing boot.
  it.each(['the fifth of december', '2026-13-45T00:00:00Z', ''])(
    'falls back to the default when set to %s',
    (value) => {
      process.env[ENV_KEY] = value;

      expect(configuration().entitlements.gracePeriodClaimEndsAt).toStrictEqual(
        new Date('2026-12-05T12:30:00Z'),
      );
    },
  );
});

describe('configuration - features.tokenApprovals', () => {
  const ENV_KEY = 'FF_TOKEN_APPROVALS';
  const original = process.env[ENV_KEY];

  afterEach(() => {
    if (original === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = original;
    }
  });

  it('defaults to false when unset', () => {
    delete process.env[ENV_KEY];

    expect(configuration().features.tokenApprovals).toBe(false);
  });

  it.each(['true', 'TRUE', 'True'])('is enabled when set to %s', (value) => {
    process.env[ENV_KEY] = value;

    expect(configuration().features.tokenApprovals).toBe(true);
  });

  it.each(['false', '0', '1'])('is disabled when set to %s', (value) => {
    process.env[ENV_KEY] = value;

    expect(configuration().features.tokenApprovals).toBe(false);
  });
});

describe('configuration - tokenApprovals defaults', () => {
  const ENV_KEYS = [
    'MORALIS_BASE_URI',
    'MORALIS_APPROVALS_PAGE_SIZE',
    'MORALIS_APPROVALS_MAX_PAGES',
    'MORALIS_TIMEOUT_MILLISECONDS',
    'TOKEN_APPROVALS_MULTICALL_ADDRESS',
    'TOKEN_APPROVALS_MULTICALL_BATCH_SIZE',
    'TOKEN_APPROVALS_ISOLATED_READ_BATCH_SIZE',
    'TOKEN_APPROVALS_RPC_TIMEOUT_MILLISECONDS',
    'TOKEN_APPROVALS_LOGO_BATCH_SIZE',
    'TOKEN_APPROVALS_RATE_LIMIT_MAX',
    'TOKEN_APPROVALS_RATE_LIMIT_WINDOW_SECONDS',
  ];
  const original = Object.fromEntries(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (original[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original[key];
      }
    }
  });

  it('serves Ethereum, Polygon and Sepolia with bounded paging, timeouts and rate limit', () => {
    expect(configuration().tokenApprovals).toEqual({
      moralis: {
        baseUri: 'https://deep-index.moralis.io/api/v2.2',
        apiKey: process.env.MORALIS_API_KEY,
        chains: { '1': 'eth', '137': 'polygon', '11155111': 'sepolia' },
        pageSize: 100,
        maxPages: 2,
        timeoutMilliseconds: 30_000,
      },
      multicallAddress: '0xcA11bde05977b3631167028862bE2a173976CA11',
      multicallBatchSize: 1_024,
      isolatedReadBatchSize: 10,
      rpcTimeoutMilliseconds: 30_000,
      logoBatchSize: 20,
      rateLimit: { max: 1_000, windowSeconds: 86_400 },
    });
  });
});
