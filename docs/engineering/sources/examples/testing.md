<!--
  SPDX-License-Identifier: FSL-1.1-MIT
 -->

# Testing Examples

Concrete `Avoid` / `Prefer` shapes lifted from CGW PR review feedback. Each
block traces back to the originating PR and `RL-*` so the source review can
be re-read without grepping. See `../rules.json` for the durable rules these
examples illustrate.

## TEST-01 — Use a builder for repeated entity fixtures

Source: PR #2884, #2883 (RL-20260506-002)

### Avoid

Copy-pasting object literals across tests when the same entity shape is
constructed more than once:

```ts
const entity = {
  fallbackHandler: getAddress(faker.finance.ethereumAddress()),
  guard: getAddress(faker.finance.ethereumAddress()),
  moduleGuard: getAddress(faker.finance.ethereumAddress()),
  enabledModules: [getAddress(faker.finance.ethereumAddress())],
};
```

### Prefer

A `Builder<T>` with `.with(field, value)` that lives next to the entity, so
each test only spells out the fields it cares about:

```ts
const entity = entityBuilder()
  .with('guard', specificGuard)
  .build();
```

### Why

Inline literals drift across tests as the entity shape evolves; a missing
field one place and an out-of-date constant in another silently weaken
assertions. The repo's `Builder<T>` pattern keeps a single source of truth
for each shape and lets a test override only what matters to that case.

## TEST-02 — Suffix matches the test layer

Source: PR #2886, #2884 (RL-20260506-001) — also relevant to NAME-01

### Avoid

Picking the suffix to match sibling files:

```text
src/modules/owners/routes/
├── owners.controller.v1.spec.ts             // unit
├── owners.controller.v2.spec.ts             // unit
└── owners.controller.v3.integration.spec.ts // boots Nest, hits DB
```

…or the inverse, naming a Nest-bootstrapped suite `*.spec.ts` because the
neighbours do.

### Prefer

Pick the suffix from what the test actually does:

- `*.spec.ts` — unit, no Nest bootstrap, no DB / Redis / queue.
- `*.integration.spec.ts` — boots Nest modules or hits a real DB.

If the existing siblings have the wrong suffix for the layer they exercise,
that is a separate cleanup, not a reason to keep extending the wrong name.

### Why

Two reviewers in the same week pulled in opposite directions on this PR —
one asked for `.spec.ts` for sibling consistency, the other asked for
`.integration.spec.ts` because the suite booted Nest. The team's answer is
that the suffix encodes the test layer, not the file's neighbours, so unit
runs can stay fast and integration runs stay reproducible.

## TEST-04 — When a required field is added to config, update every fixture

Source: PR #2873 (RL-20260506-004)

### Avoid

Adding a new required field to the validated configuration schema and
updating only the `validConfiguration` fixture:

```ts
// configuration.schema.ts
RootConfigurationSchema = z.object({
  // ...
  REQUIRED_NEW_FIELD: z.string(), // newly required
});

// __tests__/configuration.ts
export const validConfiguration = { ..., REQUIRED_NEW_FIELD: 'value' };
// invalidConfiguration variants left as-is — still missing REQUIRED_NEW_FIELD
```

### Prefer

Add the field to every fixture the schema is parsed against, including
`invalidConfiguration` variants that test unrelated invalid fields, plus the
`it.each` listing required keys:

```ts
const baseInvalid = { ..., REQUIRED_NEW_FIELD: 'value' };
export const invalidLogLevelConfig = { ...baseInvalid, LOG_LEVEL: 'wat' };
// it.each for required keys also lists REQUIRED_NEW_FIELD
```

### Why

If `invalidLogLevelConfig` is missing `REQUIRED_NEW_FIELD`, the parser fails
on the new field rather than the intended `LOG_LEVEL` problem, so the test
silently asserts the wrong thing and looks green for the wrong reason.

## TEST-05 — Restore `process.env` and trim secret-shaped strings

Source: PR #2829 (RL-20251219-002)

### Avoid

Mutating `process.env.NODE_ENV` per test without restoring, and validating
secret-shaped strings without trimming:

```ts
it('rejects empty API_KEY in production', () => {
  process.env.NODE_ENV = 'production';
  expect(() => validate({ API_KEY: '' })).toThrow();
});
// other tests now also see NODE_ENV=production
```

### Prefer

Snapshot `NODE_ENV` once at file scope and restore in `afterEach`; assert
that whitespace-only secrets are rejected because the validator trims:

```ts
let originalNodeEnv: string | undefined;
beforeAll(() => { originalNodeEnv = process.env.NODE_ENV; });
afterEach(() => { process.env.NODE_ENV = originalNodeEnv; });

it.each(['', '   '])('rejects blank API_KEY in production', (apiKey) => {
  process.env.NODE_ENV = 'production';
  expect(() => validate({ API_KEY: apiKey })).toThrow();
});
```

### Why

Leaking `NODE_ENV=production` into later tests is a classic order-dependent
failure — pass alone, fail in suite. The `'   '` row catches the easy
mistake of letting whitespace stand in for a configured secret.

## TEST-09 — Cover the negative paths around safety-critical extraction

Source: PR #2854 (RL-20251223-002)

### Avoid

Testing only the positive path of a security-relevant extractor:

```ts
it('returns UNOFFICIAL when handler is not official Safe or trusted', () => {
  // happy path only — extracts handler, classifies as unofficial
});
```

### Prefer

Add explicit negative-path tests for the inputs an attacker or buggy caller
can supply:

```ts
it('returns undefined when the parameter name does not match');
it('returns undefined when the address fails isAddress');
it('keeps the last value when setHandler is called multiple times');
it('returns undefined when tx.data exists but parameters are missing');
it('omits the warning when the handler is an official Safe handler');
```

### Why

The bug class here is "we extract or classify, but the inputs we did not
test slip through and reach a downstream branch that assumes shape." Each
negative-path test pins one of those slipping inputs, including the
official-handler false-positive path that exists specifically to suppress
noise.

## TEST-01 — Use rawify for mocked raw network payloads

Source: PR #2831 (RL-20260710-003)

### Avoid

Casting a mocked response body because `NetworkResponse<T>.data` is a
`Raw<T>`:

```ts
fetchClientMock.mockResolvedValueOnce({
  status: 200,
  data: {} as never,
})
```

### Prefer

```ts
fetchClientMock.mockResolvedValueOnce({
  status: 200,
  data: rawify({}),
})
```

### Why

`as never` silences the branded `Raw<T>` wrapper rather than producing one, so
the mock stops resembling what the datasource actually receives and any later
shape change goes unnoticed. `rawify()` is the repo's helper for exactly this
wrapping and keeps the fixture type-checked against the real response type.

## TEST-08 — Assert a negative invariant negatively, over the whole collection

Source: PR #3334 (RL-20260812-001)

### Avoid

A test titled on an absence that asserts some other value at index 0:

```ts
it('should not return INCOMPATIBLE_SAFE for a supported entity', async () => {
  const result = await service.analyse(request)

  expect(result[address]?.GROUP?.[0]?.type).toBe('MISSING_OWNERSHIP')
})
```

### Prefer

```ts
it('should not return INCOMPATIBLE_SAFE for a supported entity', async () => {
  const result = await service.analyse(request)

  expect(result[address]?.GROUP?.map((issue) => issue.type) ?? []).not.toContain(
    'INCOMPATIBLE_SAFE',
  )
})
```

### Why

The first form passes if a regression makes both codes coexist, or reorders
them — the titled invariant rots while the suite stays green. Asserting the
absence over the whole collection tests what the title claims. When the setup
is contrived to also produce a positive outcome, assert that separately rather
than letting it stand in for the negative.

## TEST-08 — Pin the field the assertion is about

Source: PR #3485 (RL-20260923-001)

### Avoid

```ts
const subscription = subscriptionBuilder().build(); // hasPaymentMethod: faker boolean

// ...request...

expect(body[0].hasPaymentMethod).toBe(subscription.hasPaymentMethod);
```

### Prefer

```ts
const subscription = subscriptionBuilder()
  .with('hasPaymentMethod', true)
  .build();

// ...request...

expect(body[0].hasPaymentMethod).toBe(true);
```

### Why

Echoing a random boolean passes for either value, so the test does not say which
case it covers, and its meaning changes with the seed. Pin the field the
assertion is about and leave faker on the fields the test does not reason about.

## TEST-09 — Prove a lock wait by observing it, not by sleeping

Source: PR #3375 (RL-20261009-013)

### Avoid

Racing the call under test against a timer and reading "still pending" as
"blocked":

```ts
const outcome = await Promise.race([
  change.then(() => 'decided', () => 'decided'),
  new Promise((resolve) => setTimeout(() => resolve('waiting'), 500)),
]);
expect(outcome).toBe('waiting');
```

### Prefer

```ts
const waitForBlockedQuery = async (): Promise<void> => {
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const [{ count }] = await dataSource.query(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if (count > 0) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_INTERVAL_MS));
  }
  throw new Error('No query blocked on a lock.');
};
```

### Why

The sleep costs its full length on every run and only shows the call had not
finished yet, not why. Polling returns as soon as the block happens and
asserts the lock wait itself.

## TEST-08 — Assert the parse succeeded before its value

Source: PR #3593 (RL-20261002-009)

### Avoid

```ts
const result = BooleanStringSchema.safeParse('false');

expect(result.success && result.data).toBe(false);
```

### Prefer

```ts
const result = BooleanStringSchema.safeParse('false');

expect(result.success).toBe(true);
expect(result.success && result.data).toBe(false);
```

### Why

`result.success && result.data` is `false` when the parse fails too, so the
case passes against a schema that rejects `'false'`. Asserting `success` first
puts the test on the path its name claims.

## TEST-08 — Pin a randomized test-config value the scenario needs

Source: PR #3742 (RL-20260923-001)

### Avoid

```ts
const moduleFixture = await createTestModule({
  config: () => ({
    ...defaultConfiguration,
    features: { ...defaultConfiguration.features, zerion: true },
  }),
});
```

### Prefer

```ts
const moduleFixture = await createTestModule({
  config: () => ({
    ...defaultConfiguration,
    features: { ...defaultConfiguration.features, zerion: true },
    mappings: {
      ...defaultConfiguration.mappings,
      safe: { ...defaultConfiguration.mappings.safe, maxOverviews: 10 },
    },
  }),
});
```

### Why

The test configuration draws `maxOverviews` from 1 to 5. A two-chain scenario
needs at least 2, so it failed whenever the draw was 1. A value the scenario
depends on is pinned in its own config override.

## TEST-04 — Assert which check denied, not only the status

Source: PR #3623 (RL-20260615-001)

### Avoid

```ts
expect(response.status).toBe(HttpStatus.FORBIDDEN);
```

### Prefer

```ts
expect(response.status).toBe(HttpStatus.FORBIDDEN);
expect(response.body).toMatchObject({
  message: 'User is not a member of this workspace',
});
```

### Why

The Safe-in-Workspace check also answers 403, and it ran first for a Safe
outside the Workspace. Checking the message keeps the test on the member check
when the order of checks changes.

## TEST-05 — Teardown survives a setup that failed halfway

Source: PR #3814 (RL-20261123-003)

### Avoid

```ts
afterAll(async () => {
  await app.close();
  await destroyTestDatabase(database);
});
```

### Prefer

```ts
afterAll(async () => {
  try {
    await app?.close();
  } finally {
    if (database) await destroyTestDatabase(database);
  }
});
```

### Why

When the module fails to build, `app` is undefined. The teardown then throws on
it and the test database stays behind.

## TEST-09 — A sum test needs values that float gets wrong

Source: PR #3886 (RL-20261208-001)

### Avoid

```ts
expect(sumFiat(['10', '20'])).toBe('30');
```

### Prefer

```ts
expect(sumFiat(['0.1', '0.2'])).toBe('0.3');
```

### Why

`0.1 + 0.2` is `0.30000000000000004` as a `Number`, so only the second case
fails when the exact sum is replaced by a float one.

## TEST-08 — Give every candidate its own value

Source: PR #3945 (RL-20261214-002)

### Avoid

```ts
data: [row('polygon', 2500), row('base', 2500)],
// ...
expect(item.fiatTotal).toBe('2500');
```

### Prefer

```ts
const polygon = rowValues();
const base = rowValues();
data: [row('polygon', polygon.value), row('base', base.value)],
// ...
expect(item.fiatTotal).toBe(polygon.fiatTotal);
```

### Why

With equal values the assertion passes whichever chain the code picks, which is
the one thing the test should prove.

## TEST-09 — A passthrough mock cannot prove encryption

Source: PR #3956 (RL-20261221-006)

### Avoid

```ts
encryption.encryptName.mockImplementation((name) => Promise.resolve(name));
// ...
expect(row.name).toBe(name);
```

### Prefer

```ts
const ciphertext = `kms:v1:${faker.string.alphanumeric(16)}`;
encryption.encryptName.mockResolvedValue(ciphertext);
// ...
expect(row.name).toBe(ciphertext);
```

### Why

When plaintext and ciphertext are equal, a write that skips the encryption passes.
Repeat the case for every insert and update path.
