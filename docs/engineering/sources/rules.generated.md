# Engineering Rules

> Generated from `rules.json`. Do not edit by hand; edit `rules.json`, then regenerate this file.

## 📑 Quick Index

| ID | Title | Group |
| --- | --- | --- |
| [`CHANGE-01`](#change-01) | Smallest correct change | general / scope |
| [`CHANGE-02`](#change-02) | No unrelated drive-by edits | general / scope |
| [`CHANGE-03`](#change-03) | Tooling parity preserved | general / scope |
| [`CHANGE-04`](#change-04) | External contracts versioned | general / scope |
| [`PR-01`](#pr-01) | New abstractions justified | general / scope |
| [`PR-02`](#pr-02) | Docs aligned with behavior | general / scope |
| [`MOD-01`](#mod-01) | Behavior in the right module | general / modules |
| [`MOD-02`](#mod-02) | Persistence behind repositories | general / modules |
| [`MOD-04`](#mod-04) | No private behavior leaks | general / modules |
| [`MOD-05`](#mod-05) | No new forwardRef cycles | general / modules |
| [`NAME-01`](#name-01) | Names reveal behavior | general / naming |
| [`REUSE-01`](#reuse-01) | Reuse existing helpers | general / naming |
| [`STYLE-01`](#style-01) | Document non-trivial code | general / naming |
| [`TYPE-01`](#type-01) | Use project types | general / types |
| [`TYPE-02`](#type-02) | Schemas in entity files | general / types |
| [`TYPE-03`](#type-03) | Validate external inputs | general / types |
| [`TYPE-04`](#type-04) | DTO matches wire shape | general / types |
| [`TYPE-05`](#type-05) | Parser generics complete | general / types |
| [`TYPE-06`](#type-06) | No unsafe casts | general / types |
| [`AUTH-05`](#auth-05) | Space routes enforce membership before data access | general / auth |
| [`ROUTE-01`](#route-01) | Controllers are HTTP boundary | general / routes |
| [`ROUTE-02`](#route-02) | Inputs validated at controller | general / routes |
| [`ROUTE-03`](#route-03) | Stable empty shapes | general / routes |
| [`DB-01`](#db-01) | Unique constraint matches lifecycle | general / database |
| [`DB-02`](#db-02) | Atomic state transitions | general / database |
| [`DB-03`](#db-03) | No redundant DB trips | general / database |
| [`DB-04`](#db-04) | DB errors mapped at write boundary | general / database |
| [`DB-05`](#db-05) | Migrations agree with code | general / database |
| [`CACHE-01`](#cache-01) | Multi-step cache writes checked | general / cache |
| [`CACHE-02`](#cache-02) | Cache keys cover all inputs | general / cache |
| [`CONFIG-01`](#config-01) | Defaults safe and OSS-generic | general / config |
| [`CONFIG-02`](#config-02) | Config fails fast | general / config |
| [`CONFIG-03`](#config-03) | TTLs are config | general / config |
| [`CONFIG-04`](#config-04) | Pinned runtime versions | general / config |
| [`CONFIG-05`](#config-05) | Env metadata matches runtime | general / config |
| [`PERF-01`](#perf-01) | Batch and parallelize I/O | general / performance |
| [`TEST-01`](#test-01) | Use builders and fakes | general / tests |
| [`TEST-02`](#test-02) | Right test layer (pyramid) | general / tests |
| [`TEST-04`](#test-04) | Cover security paths | general / tests |
| [`TEST-05`](#test-05) | Scoped test cleanup | general / tests |
| [`TEST-06`](#test-06) | Fixtures fail loudly | general / tests |
| [`TEST-07`](#test-07) | Pipeline coverage | general / tests |
| [`TEST-08`](#test-08) | Test names match assertions | general / tests |
| [`TEST-09`](#test-09) | Cover edges and determinism | general / tests |
| [`LOG-01`](#log-01) | Operational log levels | general / logging |
| [`LOG-04`](#log-04) | Structured logs and asError | general / logging |
| [`SEC-01`](#sec-01) | Validate redirect targets | general / security |
| [`SEC-02`](#sec-02) | Bounded sensitive fields | general / security |
| [`SEC-03`](#sec-03) | CI and dependency intake are privilege boundaries | general / security |
| [`CACHE-03`](#cache-03) | Cached payload shape is canonical once | general / cache |
| [`CACHE-04`](#cache-04) | Upstream reads cached and cleared with their source | cache |
| [`DATA-01`](#data-01) | Aggregates match returned items and signed values | general / data |
| [`DATA-02`](#data-02) | Absence is proven, not assumed | general / data |
| [`TX-01`](#tx-01) | Decode what the transaction executes | transactions |
| [`RESILIENCE-01`](#resilience-01) | Resilience policy semantics | resilience |

---

## 🌐 general › scope

<a id="change-01"></a>
### `CHANGE-01` Smallest correct change

> **general** · scope · ↩ `RL-20260703-001` · `RL-20260714-002` · `RL-20260713-004` · `RL-20260810-001` · `RL-20260923-002` · `RL-20261008-006` · `RL-20261009-006` · `RL-20261117-001` · `RL-20261221-004`

**📜 Rule**\
A PR should be the smallest correct change for the behavior; avoid surrounding cleanup, helpers, abstractions, or refactors that the change does not require. When retiring a deprecated surface, remove the entire family (all `/raw` endpoints) in one PR, not a single instance. Removing a provider sweeps every dependent surface (now-dead interface params, feature flags, `.env.sample.json`, devcontainer, launch.json, test overrides) and locks intentional behavior changes in with a test. Before refactoring a path, verify it is used — unused surfaces get removed, not improved. A PR that removes or retypes a shared symbol merges `main` and searches for callers again before it merges, since new ones may have landed. Removing a flag also removes the wrappers, test overrides and doc sentences that existed for it, tests the paths that now always run, and says in the description that a rollback means a revert.

**✅ Check**\
> Is this the smallest correct change for the behavior?

---

<a id="change-02"></a>
### `CHANGE-02` No unrelated drive-by edits

> **general** · scope · 1 example · ↩ `RL-20251211-001` · `RL-20260810-003` · `RL-20260821-001` · `RL-20261002-008` · `RL-20261014-011` · `RL-20261116-001` · `RL-20261125-001` · `RL-20261214-001`

**📜 Rule**\
Keep unrelated docs, config, formatting, or generated changes out of feature PRs. Issue references go in the PR body, not the subject, and the subject stays within 72 characters — squash-merge makes it a permanent commit subject; the body holds the template's sections, not local verification logs. When a review reveals a pattern repeated repo-wide, fix the lines the PR already touches rather than expanding into a sweep. Title and body describe the final diff: when review renames a variable or changes behavior, both are updated before merge. The type states what a client of the gateway sees: `feat` only for a visible change, never `refactor` when behavior changes; a change across modules carries no scope.

**✅ Check**\
> Did I avoid unrelated docs/config/formatting/generated changes, and do the title and body describe the final diff?

<details>
<summary><strong>💡 Example</strong> — <code>examples/scope-and-pr-hygiene.md</code> § <em>change-02-do-not-bundle-unrelated-test-or-tooling-fixes-into-a-feature-pr</em></summary>

<br>

**CHANGE-02 — Do not bundle unrelated test or tooling fixes into a feature PR**

Source: PR #2845 (RL-20251211-001)

### Avoid

Slipping an unrelated test infrastructure fix (faker seed reset,
race-condition shim, lint sweep) into a feature branch:

```ts
// PR title: feat: add Linea network support
// inside an unrelated controller spec:
beforeEach(async () => {
  // Reset faker seed to ensure consistent values when running all tests
  faker.seed(123);
  // ...rest of the original setup
});
```

### Prefer

Branch the cleanup into its own PR so the review reads only one
concern at a time:

```bash
git switch main
git switch -c chore/reset-faker-seed-in-imitation-spec
# move the seed-reset commit here
gh pr create --title "test: reset faker seed in imitation spec to fix flake"
# the original feature PR rebases without the test-only commit
```

### Why

A reviewer scanning a Linea support PR is not primed to spot subtle
test seed regressions, and a future bisect points at the feature
commit when the regression is actually in the bundled cleanup. Even
a one-line drive-by costs more in review attention than a follow-up
PR costs in process — especially when the cleanup itself deserves a
focused review of why the test was flaky to begin with.

<sub>Source: <a href="examples/scope-and-pr-hygiene.md#change-02-do-not-bundle-unrelated-test-or-tooling-fixes-into-a-feature-pr">examples/scope-and-pr-hygiene.md#change-02-do-not-bundle-unrelated-test-or-tooling-fixes-into-a-feature-pr</a></sub>

</details>

---

<a id="change-03"></a>
### `CHANGE-03` Tooling parity preserved

> **general** · scope · 1 example · ↩ `RL-20260622-001` · `RL-20260622-002` · `RL-20260929-001` · `RL-20261009-005`

**📜 Rule**\
Tooling work (lint, formatter, build, CI, test runner) must preserve previous behavior, rule parity, and docs. In CI, never cache linked `node_modules` — a cache hit skips `yarn install --immutable` and its hardened-mode supply-chain verification; cache the package-manager download cache and install unconditionally. PRs keep a whole-program type check (`tsc --noEmit -p tsconfig.build.json`; ts-jest only checks files tests import), and jobs that read `dist/` (migrations) need the full build. CI steps fail loudly: a script asserts the HTTP status it captures, a dispatched input is validated before the pipeline spends minutes on it, and a parser of tool output warns on format drift instead of skipping silently.

**✅ Check**\
> If this is tooling/CI work, did I preserve behavior, rule parity, and docs, and does every step fail loudly?

<details>
<summary><strong>💡 Example</strong> — <code>examples/configuration.md</code> § <em>change-03-subpath-imports-give-every-tool-a-types-target</em></summary>

<br>

**CHANGE-03 — Subpath imports give every tool a `types` target**

Source: PR #3551 (RL-20261009-005)

### Avoid

A custom condition only some tools are told about. Biome does not know
`source`, falls through to `default` (absent in the CI lint job), and its
type-aware rules silently lose cross-module types:

```json
"imports": {
  "#/*": {
    "source": "./src/*.ts",
    "default": "./dist/src/*.js"
  }
}
```

### Prefer

```json
"imports": {
  "#/*": {
    "types": "./src/*.ts",
    "source": "./src/*.ts",
    "default": "./dist/src/*.js"
  }
}
```

### Why

`types` is a condition every TypeScript-aware tool understands, and Node
ignores it at runtime. Without it, rules such as `noFloatingPromises` stop
firing for new violations through `#/` while whole-tree lint counts stay the
same, so nothing shows the loss.

<sub>Source: <a href="examples/configuration.md#change-03-subpath-imports-give-every-tool-a-types-target">examples/configuration.md#change-03-subpath-imports-give-every-tool-a-types-target</a></sub>

</details>

---

<a id="change-04"></a>
### `CHANGE-04` External contracts versioned

> **general** · scope · 1 example · ↩ `RL-20260108-001` · `RL-20251204-001` · `RL-20260729-003` · `RL-20260827-001` · `RL-20261001-003` · `RL-20261026-002` · `RL-20261119-001` · `RL-20261203-001` · `RL-20261204-001` · `RL-20261204-002` · `RL-20261216-001`

**📜 Rule**\
Changes to released external API contracts must be versioned or explicitly backward-compatible; renames of env vars must keep the old name as a fallback for one release. A response-shape change identifies its consuming client and lands only once that client's compatibility change is merged or confirmed on the PR. A compatibility alias has a defined life — on the next touch of that schema, check the replacement's deploy date and delete the alias rather than carrying it forward. An observability problem is not a reason to change a published contract: filter where the noise is measured. A field superseded by a new one is marked `deprecated: true` in its `@ApiProperty`, naming the replacement, in the PR that adds the replacement. A new key sent to another service states in the PR how every deployed version of that service treats it. A changed status code (400 to 422) is stated in the PR description. State that the previous version issued (a cookie, a queued job) can arrive after the deploy and has a tested outcome.

**✅ Check**\
> If this changes an external contract, is it versioned or explicitly backward-compatible, and is any superseded field marked deprecated?

<details>
<summary><strong>💡 Example</strong> — <code>examples/configuration.md</code> § <em>change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release</em></summary>

<br>

**CHANGE-04 / CONFIG-05 — Env-var rename keeps the old name as a fallback for one release**

Source: PR #2851 (RL-20260108-001)

### Avoid

Renaming an env var in the configuration loader while the PR description
claims backwards compatibility, and updating only `.env.sample` for the
new name:

```ts
// configuration.ts
features: {
  // was: FF_ZERION_BALANCES_CHAIN_IDS
  zerionBalancesEnabled: !!process.env.FF_ZERION_ENABLED,
},
```

Existing deployments still ship with `FF_ZERION_BALANCES_CHAIN_IDS=...`
in their environment and quietly turn the feature off on the next
release.

### Prefer

Read both names for one release; document the new name as authoritative
in `.env.sample`; remove the legacy fallback only in a follow-up PR:

```ts
// configuration.ts
features: {
  zerionBalancesEnabled:
    process.env.FF_ZERION_ENABLED !== undefined
      ? process.env.FF_ZERION_ENABLED.toLowerCase() === 'true'
      : // legacy, remove next release: a non-empty chain list enabled it
        (process.env.FF_ZERION_BALANCES_CHAIN_IDS ?? '').trim() !== '',
},
```

The new flag parses strictly per CONFIG-02 and wins whenever it is set; the
legacy variable keeps the meaning it had (a chain list, not a boolean) only
until the follow-up PR deletes it.

`.env.sample` lists the new var with the canonical default; the old
name is mentioned in a comment so operators know what to migrate from.

### Why

Env vars are part of the deployed contract. A rename without a fallback
is a silent feature flip on every consumer that did not redeploy with
the new name. Reading both for one release lets operations migrate
during a normal rollout window, after which the legacy branch can be
deleted with a clean PR that only touches the loader.

<sub>Source: <a href="examples/configuration.md#change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release">examples/configuration.md#change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release</a></sub>

</details>

---

<a id="pr-01"></a>
### `PR-01` New abstractions justified

> **general** · scope · 1 example · ↩ `RL-20260626-003` · `RL-20260706-001` · `RL-20260818-001` · `RL-20260826-001` · `RL-20260707-001` · `RL-20261001-005` · `RL-20261009-010` · `RL-20261014-007` · `RL-20261026-006` · `RL-20261119-003` · `RL-20261125-001` · `RL-20261208-002` · `RL-20261208-005` · `RL-20261209-002`

**📜 Rule**\
New files, providers, interfaces, helpers, factories, injection tokens, or module exports must have a real reuse, boundary, or testability reason. Do not model states whose variants change no reader's behavior — a status union where 'degraded' and 'missing' lead to the same outcome should be a plain map with absent keys. Do not stack another feature gate onto an already multi-gated path — consolidate the existing gates, and verify a new branch is actually reachable. A concrete service injection is right while there is exactly one implementation (`CaptchaGuard` precedent); introduce the interface when a real second implementation exists (e.g. a disabled-mode no-op). Before adding a layer that shares, retries or caches, check whether the layer below already does it. Bind config in dynamic modules so one service can be reused. Do not merge superficially similar security guards — coupling two security paths is worse than duplication.

**✅ Check**\
> Can I justify every new abstraction or file?

<details>
<summary><strong>💡 Example</strong> — <code>examples/scope-and-pr-hygiene.md</code> § <em>pr-01-a-required-parameter-is-not-an-enforcement-mechanism</em></summary>

<br>

**PR-01 — A required parameter is not an enforcement mechanism**

Source: PR #3390 (RL-20260826-001)

### Avoid

Threading a callback through a repository so callers "cannot forget" the check:

```ts
await this.repository.create({
  spaceId,
  payload,
  assertSeats: (used) => quota.assert(used), // required, so it cannot be skipped
})
```

### Prefer

Leave the signature plain, and prove the rule with a test through the real
stack:

```ts
it('rejects a create that would exceed the quota', async () => {
  await seedToQuota(spaceId)

  await request(app.getHttpServer()).post(`/v1/spaces/${spaceId}/items`).send(payload).expect(402)
  await expect(countRows(spaceId)).resolves.toBe(QUOTA)
})
```

### Why

The required parameter forces a caller to pass something, not the right thing —
the spec in that very repo already passed `noSeatLimit = () => {}` and compiled.
Forgetting the check and passing a wrong rule then fail identically, so the
signature bought nothing while adding a callback to a repository interface. When
the argument for an abstraction is that it prevents a mistake, ask which test
catches the mistake and write that instead.

<sub>Source: <a href="examples/scope-and-pr-hygiene.md#pr-01-a-required-parameter-is-not-an-enforcement-mechanism">examples/scope-and-pr-hygiene.md#pr-01-a-required-parameter-is-not-an-enforcement-mechanism</a></sub>

</details>

---

<a id="pr-02"></a>
### `PR-02` Docs aligned with behavior

> **general** · scope · 1 example · ↩ `RL-20260128-002` · `RL-20260116-001` · `RL-20260108-002` · `RL-20260108-003` · `RL-20260623-001` · `RL-20251209-003` · `RL-20260723-006` · `RL-20260807-002` · `RL-20260820-001` · `RL-20260921-003` · `RL-20261009-008` · `RL-20261014-005` · `RL-20261016-001` · `RL-20261026-008` · `RL-20261028-001` · `RL-20261117-002` · `RL-20261120-003` · `RL-20261130-002` · `RL-20261204-004` · `RL-20261216-006` · `RL-20261221-004`

**📜 Rule**\
Docs, samples, runbooks, and `.env.sample` must reflect the final behavior of the PR. Docs do not carry exact counts (test totals) that drift with every PR. Swagger descriptions do not restate enum members; let the schema or `enum` metadata carry the value list, interpolate the constant for any limit or value set the text names, and add a response decorator for every outcome the change introduces (a new 422). Operator runbooks are part of the safety contract: a change that alters what is safe to do in which order rewrites them in the same PR, citing symbolic constants rather than repeating literals. A change that alters a pattern the guides document updates those guides in the same PR — including changes arriving via a merge — and the check is whether the rule still describes the code, not merely whether its paths resolve. A guide does not enumerate or restate what another guide owns — it points at the owner and declares open sets open. Module-specific docs live in that module's `README.md`; the root README links them instead of holding them. An example in a guide is code that exists on `main` and breaks no other rule.

**✅ Check**\
> Are docs, samples, and runbooks aligned with the final behavior?

<details>
<summary><strong>💡 Example</strong> — <code>examples/controllers-and-swagger.md</code> § <em>pr-02-swagger-text-interpolates-the-constant-it-names</em></summary>

<br>

**PR-02 — Swagger text interpolates the constant it names**

Source: PR #3619 (RL-20261028-001)

### Avoid

```ts
@ApiBadRequestResponse({
  description: 'Invalid identifier, or the parent already has 8 items',
})
```

### Prefer

```ts
@ApiBadRequestResponse({
  description: `Invalid identifier, or the parent already has ${MAX_ITEMS_PER_PARENT} items`,
})
```

### Why

The limit lives in one constant. A literal in the description stays behind
when the constant changes, and the published contract then documents the old
value.

<sub>Source: <a href="examples/controllers-and-swagger.md#pr-02-swagger-text-interpolates-the-constant-it-names">examples/controllers-and-swagger.md#pr-02-swagger-text-interpolates-the-constant-it-names</a></sub>

</details>

---

## 🌐 general › modules

<a id="mod-01"></a>
### `MOD-01` Behavior in the right module

> **general** · modules · ↩ `RL-20260128-002` · `RL-20260608-002` · `RL-20260608-003` · `RL-20260710-004` · `RL-20260707-003` · `RL-20260717-003` · `RL-20260922-001` · `RL-20260925-004` · `RL-20261016-005` · `RL-20261110-003` · `RL-20261208-005`

**📜 Rule**\
New API/product behavior belongs in the matching module shape; do not bolt routes onto unrelated modules; do not bypass an existing feature flag by importing a gated module unconditionally. Default-off feature modules stay scoped: not `@Global()`, not registered in the shared test module — override only in the specs that exercise them. Domain services depend on a feature-scoped orchestration service, not on generic infrastructure services (email, queues) directly. One upstream service maps to one module, one config section (topic name, no `-service` suffix), and one namespace/cache prefix. Provider-specific calls live in that provider's API service — no parallel clients, and generic clients do not own business tunables. Never bypass `NetworkService` with a raw `fetch` — extend the shared client (e.g. plain-text response bodies) so logging and circuit breakers stay in the path, and pass query values as `networkRequest.params`, never a hand-built query string. A Space-scoped route (`spaces/:spaceId/...`) lives in the module that owns the capability and imports `SpacesModule` for the membership assertion; Spaces does not host other features' routes.

**✅ Check**\
> Does new API/product behavior live in the right module?

---

<a id="mod-02"></a>
### `MOD-02` Persistence behind repositories

> **general** · modules · ↩ `RL-20260529-001` · `RL-20260605-001` · `RL-20260911-002` · `RL-20260928-002` · `RL-20261113-009` · `RL-20261204-003`

**📜 Rule**\
Services do not know persistence/email uniqueness internals; repositories own DB and external-data adapters. The boundary cuts both ways: repositories do not own business-rule gating — lifecycle checks such as "only INVITED can be renewed" live in the service layer. "Pre-existing" covers a mechanical pattern you merely touch, not an architectural boundary your change adds new cases to — adding through a known gap deepens it. Route services orchestrate use cases; they do not call external API datasources directly or own external-data validation and fallbacks. The exception is a check that must hold atomically with its write (the last admin, a cooldown): it stays in the repository beside that write.

**✅ Check**\
> Are persistence workflows hidden behind repositories, and do business-rule/status checks stay in services unless they must be atomic with the write?

---

<a id="mod-04"></a>
### `MOD-04` No private behavior leaks

> **general** · modules · 2 examples · ↩ `RL-20251223-001` · `RL-20251216-002` · `RL-20261016-004` · `RL-20261113-003` · `RL-20261208-006`

**📜 Rule**\
Public interfaces must not expose private helpers; do not add optional methods to shared interfaces — split with `IFooWithBar extends IFoo` instead. A module does not re-export an inner module to give one caller raw access; it adds a narrow, explicitly named method to its repository (`relayWithoutLimits()`). A symbol is exported or a method made public with its first real caller, never for a spec; a public method that leaves authorization to its caller says so in its doc comment. A module, its specs included, reaches another module only through that module's `domain/` (test builders under `datasources/` are open, see OQ-MOD-06); a test that compares both sits beside the private one.

**✅ Check**\
> Did I avoid exposing private helper behavior through public interfaces or module exports?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/schemas-and-validation.md</code> § <em>mod-04-do-not-export-private-intermediate-schemas</em></summary>

<br>

**MOD-04 — Do not export private intermediate schemas**

Source: PR #2856 (RL-20251223-001)

### Avoid

Exporting every intermediate schema "for consistency" with sibling files:

```ts
// analysis-result.entity.ts — none of these are imported elsewhere
export const FailedAnalysisResultSchema = BaseSchema.extend({ /* ... */ });
export const ModerateAnalysisResultSchema = BaseSchema.extend({ /* ... */ });

export const AnalysisResultSchema = z.discriminatedUnion('type', [
  FailedAnalysisResultSchema,
  ModerateAnalysisResultSchema,
]);
```

### Prefer

Keep intermediate schemas module-local and export only the union or the
type the rest of the codebase consumes:

```ts
const FailedAnalysisResultSchema = BaseSchema.extend({ /* ... */ });
const ModerateAnalysisResultSchema = BaseSchema.extend({ /* ... */ });

export const AnalysisResultSchema = z.discriminatedUnion('type', [
  FailedAnalysisResultSchema,
  ModerateAnalysisResultSchema,
]);
```

### Why

Exported names become part of the module's public surface even when nothing
imports them yet, and tests start asserting on each piece instead of the
contract that ships. If a future consumer or test genuinely needs the
internal schema, promote it then — with the use site as the justification.

<sub>Source: <a href="examples/schemas-and-validation.md#mod-04-do-not-export-private-intermediate-schemas">examples/schemas-and-validation.md#mod-04-do-not-export-private-intermediate-schemas</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/schemas-and-validation.md</code> § <em>mod-04-do-not-export-symbols-that-are-not-consumed-externally</em></summary>

<br>

**MOD-04 — Do not export symbols that are not consumed externally**

Source: PR #2850 (RL-20251216-002)

### Avoid

Exporting a constant or helper that no other module imports, on the
theory that it might be useful elsewhere later:

```ts
/**
 * Minimum Safe version that supports CompatibilityFallbackHandler.
 */
export const MIN_FALLBACK_HANDLER_VERSION = '>=1.3.0';
// ...nothing in the codebase imports MIN_FALLBACK_HANDLER_VERSION
```

### Prefer

Keep the symbol module-local; promote to an export when an actual
consumer or test references it:

```ts
const MIN_FALLBACK_HANDLER_VERSION = '>=1.3.0';
// Inline use within the module that owns the constant
```

### Why

Every `export` is a long-lived contract — typegen, IDE auto-import,
and downstream packages all latch on. Exporting "in case someone needs
it" multiplies the public surface without buying a real consumer; if
the next consumer needs a slightly different shape, removing the now-
imported symbol becomes a breaking change.

<sub>Source: <a href="examples/schemas-and-validation.md#mod-04-do-not-export-symbols-that-are-not-consumed-externally">examples/schemas-and-validation.md#mod-04-do-not-export-symbols-that-are-not-consumed-externally</a></sub>

</details>

---

<a id="mod-05"></a>
### `MOD-05` No new forwardRef cycles

> **general** · modules · ↩ `RL-20260529-002`

**📜 Rule**\
Avoid adding or expanding `forwardRef` cycles. Treat existing cycles as local debt; extract a third boundary instead of adding new ones.

**✅ Check**\
> Did I avoid adding or expanding `forwardRef` cycles, including not adding `forwardRef` where no circular dependency exists?

---

## 🌐 general › naming

<a id="name-01"></a>
### `NAME-01` Names reveal behavior

> **general** · naming · 1 example · ↩ `RL-20260506-001` · `RL-20260602-004` · `RL-20260922-003` · `RL-20261014-009` · `RL-20261016-008` · `RL-20261026-002` · `RL-20261030-001` · `RL-20261116-006`

**📜 Rule**\
Names must describe behavior honestly: throwing helpers use `assert*`/`*OrFail`; predicates do not throw; algorithm-bound helpers (`hashSha1`) advertise the algorithm; type/aliased imports drop redundant `as` aliases; magic offsets become named constants. Find-or-create and similar helpers must not encode a status or postcondition the method does not guarantee on every path (`findOrCreateByEmail`, not `findOrCreatePendingByEmail` when existing ACTIVE users are returned as-is). One concept keeps one name across code, config keys, flags, and errors — no product alias beside the module's name (`copilot*` next to `safeShield*`). API response fields are camelCase, never an upstream's snake_case. A setting is named after its effect (`CACHE_TTL_AFTER_TRANSACTION_SECONDS`, not `CACHE_SETTLE_SECONDS`), and our own types use our term (Safe), leaving the upstream's word (wallet) to the client of that upstream.

**✅ Check**\
> Do names describe behavior honestly, avoid redundant scope, and keep response fields camelCase?

<details>
<summary><strong>💡 Example</strong> — <code>examples/testing.md</code> § <em>test-02-suffix-matches-the-test-layer</em></summary>

<br>

**TEST-02 — Suffix matches the test layer**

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

<sub>Source: <a href="examples/testing.md#test-02-suffix-matches-the-test-layer">examples/testing.md#test-02-suffix-matches-the-test-layer</a></sub>

</details>

---

<a id="reuse-01"></a>
### `REUSE-01` Reuse existing helpers

> **general** · naming · 4 examples · ↩ `RL-20260506-003` · `RL-20251216-001` · `RL-20260615-004` · `RL-20251208-001` · `RL-20260921-004` · `RL-20260925-005` · `RL-20261002-004` · `RL-20261009-011` · `RL-20261014-004` · `RL-20261019-003` · `RL-20261028-003` · `RL-20261113-007` · `RL-20261214-003` · `RL-20261221-002`

**📜 Rule**\
Before adding a small util, search the repo and well-known libraries (`viem.isAddressEqual`, `@/logging/utils.asError`, shared schemas, `safe-deployments`); reuse `LoggingService`, `*Mapper` classes, and `HttpErrorFactory` instead of bare alternates. Cross a seam with the plain value (a timeout in ms, a plaintext address), not a caller-constructed object or caller-derived key (an `AbortSignal`, a blind-index seat key), so it is built in exactly one place. A single-item read that gains a batch variant delegates to it (`(await findByIds([id])).get(id) ?? []`) instead of keeping its own query. Plan and quota gating go through the entitlements model (`assertFeatureGranted`, `assertWithinQuota` on a seeded feature), not a live billing call or a local list of plans. A domain rule (what counts as a draft, which seats are held) has one definition that every caller uses; two copies soon disagree. A limit comes from the constant of the service that is called, not from another service's constant with a similar value.

**✅ Check**\
> Did I reuse existing helpers, constants homes, and utilities?

<details>
<summary><strong>💡 Example 1 of 4</strong> — <code>examples/repositories-and-pagination.md</code> § <em>config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent</em></summary>

<br>

**CONFIG-03 / REUSE-01 — Knobs follow the existing config-driven precedent**

Source: PR #2883 (RL-20260506-003)

### Avoid

Hardcoding a pagination/threshold knob in a new repository when sibling
repositories already read the same kind of value from configuration:

```ts
export class EntityRepository {
  async getAllByOwnerV2(...) {
    // Safety limit to prevent infinite loops
    // todo move to config, similar to chains and contracts repositories?
    const maxSequentialPages = 10;
    // ...
  }
}
```

### Prefer

Inject `IConfigurationService`, follow the precedent (`ChainsRepository`,
`ContractsRepository`) and add the knob to `configuration.ts` plus the
test fixture in the same PR:

```ts
export class EntityRepository {
  private readonly maxSequentialPages: number;

  constructor(
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    /* ... */
  ) {
    this.maxSequentialPages = configurationService.getOrThrow<number>(
      'entity.entitiesByOwner.maxSequentialPages',
    );
  }
}
```

### Why

Hardcoded knobs drift from the rest of the repo as ops needs change —
ChainsRepository can be tuned without a deploy, the new one cannot. The
TODO comment in the diff captures the author's awareness; promote it to a
real config entry now, while the surrounding code is fresh.

<sub>Source: <a href="examples/repositories-and-pagination.md#config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent">examples/repositories-and-pagination.md#config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 4</strong> — <code>examples/repositories-and-pagination.md</code> § <em>reuse-01-derive-version-lists-from-safe-deployments</em></summary>

<br>

**REUSE-01 — Derive version lists from safe-deployments**

Source: PR #2850 (RL-20251216-001)

### Avoid

Hardcoding the set of supported Safe contract or fallback-handler
versions in a constant inside the consuming module:

```ts
// Manually enumerated, gets stale with every release
export const FALLBACK_HANDLER_VERSIONS = ['1.3.0', '1.4.1'] as const;

export function getFallbackHandlerVersions(): Array<string> {
  return [...FALLBACK_HANDLER_VERSIONS].reverse();
}
```

### Prefer

Derive the list from `@safe-global/safe-deployments` so the source of
truth — the deployments package — drives the runtime set, and a
contract release does not need a coordinated edit in every consumer:

```ts
import { getCompatibilityFallbackHandlerDeployments } from '@safe-global/safe-deployments';

export function getFallbackHandlerVersions(): Array<string> {
  return getCompatibilityFallbackHandlerDeployments({ released: true })
    .map((d) => d.version)
    .sort(semverDescending);
}
```

### Why

Hardcoded version arrays drift behind the deployments package the
moment a new contract version ships. Deriving from the package keeps
the supported set self-updating — the only thing left to verify is
that the consuming code handles the new version's behavior, not that
someone remembered to add the string.

<sub>Source: <a href="examples/repositories-and-pagination.md#reuse-01-derive-version-lists-from-safe-deployments">examples/repositories-and-pagination.md#reuse-01-derive-version-lists-from-safe-deployments</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 4</strong> — <code>examples/repositories-and-pagination.md</code> § <em>reuse-01-a-single-item-read-delegates-to-its-batch-variant</em></summary>

<br>

**REUSE-01 — A single-item read delegates to its batch variant**

Source: PR #3533 (RL-20261002-004)

### Avoid

Two methods that each own the query, decryption and mapping:

```ts
public async findByParentId(id: Parent['id']): Promise<Array<Item>> {
  const rows = await repository.find({ where: { parent: { id } } });
  return await this.decrypt(id, rows);
}

public async findByParentIds(ids: Array<Parent['id']>): Promise<Map<Parent['id'], Array<Item>>> {
  // same query and decryption, batched
}
```

### Prefer

```ts
public async findByParentId(id: Parent['id']): Promise<Array<Item>> {
  return (await this.findByParentIds([id])).get(id) ?? [];
}
```

### Why

The single-item path is the batch path with one key. Delegating keeps one
query, one decryption path and one set of tests, so a fix to either cannot
miss the other.

<sub>Source: <a href="examples/repositories-and-pagination.md#reuse-01-a-single-item-read-delegates-to-its-batch-variant">examples/repositories-and-pagination.md#reuse-01-a-single-item-read-delegates-to-its-batch-variant</a></sub>

</details>

<details>
<summary><strong>💡 Example 4 of 4</strong> — <code>examples/repositories-and-pagination.md</code> § <em>reuse-01-rows-scoped-the-same-way-share-one-predicate</em></summary>

<br>

**REUSE-01 — Rows scoped the same way share one predicate**

Source: PR #3449 (RL-20261014-004)

### Avoid

A second method that copies the first one's body for another row type:

```ts
private getItemsByOwner(items: ReadonlyArray<Item>, owner: OwnerRef): Array<Item> {
  return items.filter(
    (item) => item.chainId === owner.chainId && isAddressEqual(item.owner, owner.address),
  );
}

private getBindingsByOwner(bindings: ReadonlyArray<Binding>, owner: OwnerRef): Array<Binding> {
  return bindings.filter(
    (binding) => binding.chainId === owner.chainId && isAddressEqual(binding.owner, owner.address),
  );
}
```

### Prefer

```ts
private isScopedToOwner(row: { chainId: string; owner: Address }, owner: OwnerRef): boolean {
  return row.chainId === owner.chainId && isAddressEqual(row.owner, owner.address);
}

// items.filter((item) => this.isScopedToOwner(item, owner))
// bindings.filter((binding) => this.isScopedToOwner(binding, owner))
```

### Why

The scoping rule is what stops one owner's rows showing up on another. Kept
in one predicate, a fix to the comparison (casing, chain id) reaches every row
type, and one set of tests covers it.

<sub>Source: <a href="examples/repositories-and-pagination.md#reuse-01-rows-scoped-the-same-way-share-one-predicate">examples/repositories-and-pagination.md#reuse-01-rows-scoped-the-same-way-share-one-predicate</a></sub>

</details>

---

<a id="style-01"></a>
### `STYLE-01` Document non-trivial code

> **general** · naming · 3 examples · ↩ `RL-20260506-005` · `RL-20260128-001` · `RL-20251222-001` · `RL-20260604-004` · `RL-20260609-001` · `RL-20260713-001` · `RL-20251208-002` · `RL-20251210-001` · `RL-20260821-002` · `RL-20261001-004` · `RL-20261001-005` · `RL-20261008-001` · `RL-20261008-004` · `RL-20261009-007` · `RL-20261014-006` · `RL-20261014-010` · `RL-20261026-004` · `RL-20261113-012` · `RL-20261116-007`

**📜 Rule**\
Public/non-trivial service and repository code is documented and free of dead branches, commented-out code, redundant comments, and `console.log`. Default flags safely (`isSafe = false` until proven), wrap event listeners with cleanup, and keep adapters' error contracts intact. Message/formatting logic beyond one branch gets a named helper in utils — no nested ternaries inside template literals. A function running several sequential steps splits into one named helper per step, and a per-item mapper does not own request-wide side effects. Destructuring return values is an accepted repo-wide pattern — do not demand named receivers; verify a claimed convention against the codebase before enforcing it. One exported class/type per file: errors under `domain/errors/` with their filters under `domain/exception-filters/`, guards under `routes/guards/` (never module-root `errors/` or `guards/`), entity types under `entities/`, helpers in a dedicated helpers file; a standalone function used by a single class becomes a private method. A comment that restates the line beneath it is deleted, and a comment offered to explain confusing code is a signal to restructure that code instead. When a key or signature drops a dimension, remove the now-unused parameter up the whole call chain. A function with no instance state does not stay a private method — that prices every test of it at the cost of testing its host. A comment describes the code as it now is — what it throws and returns — and carries no process narration (rollout plans, which ticket will do what); a flag's owner and removal note (CONFIG-01) is the exception.

**✅ Check**\
> Did I document public/non-trivial logic, remove dead code, and keep every comment true to the code and free of process narration?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/error-handling.md</code> § <em>style-01-log-04-internal-errors-do-not-leak-into-user-responses</em></summary>

<br>

**STYLE-01 / LOG-04 — Internal errors do not leak into user responses**

Source: PR #2856 (RL-20251222-001)

### Avoid

Forwarding the raw caught error into the user-facing response field, and
shipping the temporary `console.log` left over from local debugging:

```ts
const request_id = response.headers.get(REQUEST_ID_HEADER) ?? undefined;

// TODO: remove logging after adding Blockaid error mapping:
console.log('!!!! data:', data);

try {
  // ...
} catch (error) {
  return this.failedAnalysisResponse(
    error instanceof Error ? error.message : String(error),
  );
}
```

### Prefer

Map known internal failures to a generic user-facing response and log
the raw cause through the structured logger; leave `console.log` out of
merged code:

```ts
const request_id = response.headers.get(REQUEST_ID_HEADER) ?? undefined;

try {
  // ...
} catch (error) {
  this.loggingService.error({ type: LogType.AnalysisFailure, cause: asError(error) });
  return this.failedAnalysisResponse();
}
```

### Why

A raw HTTP error or stack trace surfacing in an analysis response gives
the consumer information they cannot act on, and routinely leaks internal
hostnames or upstream error codes. Catch-and-log keeps the diagnostic
information in a place we can mine; the response stays at the boundary's
contract.

<sub>Source: <a href="examples/error-handling.md#style-01-log-04-internal-errors-do-not-leak-into-user-responses">examples/error-handling.md#style-01-log-04-internal-errors-do-not-leak-into-user-responses</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/style.md</code> § <em>style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding</em></summary>

<br>

**STYLE-01 / TYPE-06 — Destructuring with the same name shadows the outer binding**

Source: PR #2883 (RL-20260506-005)

### Avoid

Loop control depending on a `let` that the destructure inside the loop
silently shadows:

```ts
let next: string | null = null;
do {
  const page = await api.getPage({ offset });
  const { next, results } = pageSchema.parse(page); // shadows outer `next`
  allItems.push(...results);
  if (next) {
    offset = PaginationData.fromLimitAndOffset(new URL(next)).offset;
  }
} while (next); // outer `next` never reassigned, stays null forever
```

### Prefer

Either rename in the destructure and reassign the outer variable, or
project explicitly so the shadowing cannot happen:

```ts
let next: string | null = null;
do {
  const page = await api.getPage({ offset });
  const { next: nextUrl, results } = pageSchema.parse(page);
  next = nextUrl;
  allItems.push(...results);
  if (next) {
    offset = PaginationData.fromLimitAndOffset(new URL(next)).offset;
  }
} while (next);
```

### Why

The shadowed-`next` bug is invisible in review unless you read both the
declaration and the destructure together — the inner block looks correct
in isolation, and the loop "just runs once" in tests with single-page
fixtures. Renaming in the destructure makes the assignment to the outer
binding explicit and impossible to forget.

<sub>Source: <a href="examples/style.md#style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding">examples/style.md#style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/style.md</code> § <em>style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold</em></summary>

<br>

**STYLE-01 / TYPE-06 — Name the accumulator instead of commenting the fold**

Source: PR #2824, #2831 (RL-20251208-002, RL-20251209-001)

### Avoid

A narrating comment kept in place to explain a fold whose accumulator was
never typed:

```ts
// Group issues by severity: map the type to a severity, create the bucket
// if it does not exist yet, then push the issue into it.
const grouped = items
  .filter(({ type }) => FLAGGED_TYPES.includes(type))
  .reduce((acc, { type, description, address }) => {
    const key = SEVERITY_MAP[type]
    if (!acc[key]) {
      acc[key] = []
    }
    acc[key].push({ description, address })
    return acc
  }, {} as Partial<Record<Severity, Array<Issue>>>) as GroupedIssues
```

### Prefer

```ts
const grouped = items
  .filter(({ type }) => FLAGGED_TYPES.includes(type))
  .reduce<GroupedIssues>((groups, { type, description, address }) => {
    const severity = SEVERITY_MAP[type]

    groups[severity] ??= []
    groups[severity].push({ description, address })

    return groups
  }, {})
```

### Why

The comment existed to carry what the code did not say: an untyped
accumulator, a conditional-key push, and a trailing cast to paper over both.
Declaring the accumulator through the `reduce<T>` generic makes the seed and
the result type-check on their own, and `??=` states the create-if-absent step
in one line. Both casts and the comment disappear together. An offer to
"add a comment explaining it step by step" is a restructure request — and a
comment that merely restates the line beneath it is deleted outright.

<sub>Source: <a href="examples/style.md#style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold">examples/style.md#style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold</a></sub>

</details>

---

## 🌐 general › types

<a id="type-01"></a>
### `TYPE-01` Use project types

> **general** · types · 1 example · ↩ `RL-20260609-002` · `RL-20260612-003` · `RL-20260703-002` · `RL-20260922-002` · `RL-20261001-007`

**📜 Rule**\
Use `Address`, `Hex`, project shared schemas (`@/validation/entities/schemas`), and `z.enum(getStringEnumKeys(Enum))` over `z.nativeEnum`. A param with a domain meaning uses that domain's schema (`ChainIdSchema` for `chainId`), not a generic primitive one (`NumericStringSchema`), even while the two are the same shape. `Address` is reserved for 20-byte addresses; signatures, hashes, calldata are `Hex`. A `` `0x${string}` `` type is not a finding by itself — viem's `Address` and `Hex` are that template literal type — but an address is typed `Address`, which is what `z.infer<typeof AddressSchema>` returns. UUID-shaped fields use the nominal `UUID` type from `node:crypto`, not `string`. Do not re-normalize what the canonical schema already normalizes — `AddressSchema` returns the EIP-55 checksummed form; store that. When a shared schema is too loose for a new use, tighten the shared schema with tests (or build on it via `.pipe()`) instead of forking a local copy; defer wider consolidation to its own PR.

**✅ Check**\
> Did I use project types and shared schemas first?

<details>
<summary><strong>💡 Example</strong> — <code>examples/controllers-and-swagger.md</code> § <em>type-01-domain-params-use-the-domain-schema</em></summary>

<br>

**TYPE-01 — Domain params use the domain schema**

Source: PR #3454 (RL-20260922-002)

### Avoid

```ts
@Get('recipient/:recipientAddress')
public analyzeRecipient(
  @Param('chainId', new ValidationPipe(NumericStringSchema)) chainId: string,
) {}
```

### Prefer

```ts
@Get('recipient/:recipientAddress')
public analyzeRecipient(
  @Param('chainId', new ValidationPipe(ChainIdSchema)) chainId: string,
) {}
```

### Why

`ChainIdSchema` currently has the same shape as `NumericStringSchema`, but the
domain name says what the param is. When the chain-id schema is tightened,
every route that uses it picks up the change. Routes on the generic schema
silently stay loose.

<sub>Source: <a href="examples/controllers-and-swagger.md#type-01-domain-params-use-the-domain-schema">examples/controllers-and-swagger.md#type-01-domain-params-use-the-domain-schema</a></sub>

</details>

---

<a id="type-02"></a>
### `TYPE-02` Schemas in entity files

> **general** · types · 3 examples · ↩ `RL-20260123-002` · `RL-20260116-002` · `RL-20260619-003` · `RL-20260624-001` · `RL-20260703-003` · `RL-20260710-005` · `RL-20260717-005` · `RL-20260925-003` · `RL-20260925-006` · `RL-20261027-001` · `RL-20261113-012`

**📜 Rule**\
Reusable Zod schemas live in entity/schema files, not inline in services/controllers. Apply normalization (`.transform`, defaults) at the schema layer; prefer `.nullish()` over `.nullable().optional()`. Do not stack `.default(x)` after `.catch(x)` — `.catch` already handles undefined/invalid — and extract repeated fallback fragments to a shared const. Multi-condition validation uses one `superRefine` (single pass, shared computed values, all issues collected), not a chain of `.refine`s. The `z.infer` type lives next to its schema in the same `*.entity.ts` file. Enum value sets are exported `as const` arrays consumed by `z.enum([...X])` and reused by faker builders. When a sibling entity already defines the same record/metadata shape, generalize and reuse that schema instead of re-declaring it; an inline object type repeated across signatures likewise becomes one named (generic if needed) type in the module's `domain/entities`. A transform that only reshapes input `.pipe()`s into the schema that validates the result, rather than `safeParse`-ing inside the transform and re-raising its issues.

**✅ Check**\
> Are reusable schemas in entity/schema files?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/error-handling.md</code> § <em>type-02-type-03-empty-external-error-strings-normalize-to-absence</em></summary>

<br>

**TYPE-02 / TYPE-03 — Empty external error strings normalize to absence**

Source: PR #2866 (RL-20260116-002)

### Avoid

Returning the empty string as if it were a useful error, or testing for
absence with overly specific equality:

```ts
export const prepareErrorMessage = (error?: string): string | undefined => {
  if (error === undefined || error === '') return undefined;
  const match = error.match(/GS\d{3}/);
  if (!match) return error;
  const mapped = ERROR_MAPPING[match[0]];
  return mapped ?? error; // can be '' if a mapping is empty
};
```

### Prefer

Coalesce empty and undefined at the entry, drop the redundant check, and
keep the return type honest (`string | undefined`):

```ts
export const prepareErrorMessage = (error?: string): string | undefined => {
  if (!error) return undefined;
  const match = error.match(/GS\d{3}/);
  if (!match) return error;
  return ERROR_MAPPING[match[0]] ?? error;
};
```

### Why

When an external error carries no user-facing information (`''`), the
caller wants to render "no message," not an empty string. Pushing the
normalization into the helper keeps the contract simple — every caller
either gets a non-empty string or `undefined`, never both shapes for the
same notion of absence.

<sub>Source: <a href="examples/error-handling.md#type-02-type-03-empty-external-error-strings-normalize-to-absence">examples/error-handling.md#type-02-type-03-empty-external-error-strings-normalize-to-absence</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-02-split-then-validate-pipes-into-the-parts-schema</em></summary>

<br>

**TYPE-02 — Split-then-validate pipes into the parts schema**

Source: PR #3393 (RL-20260925-003)

### Avoid

```ts
export const CompoundIdSchema = z.string().transform((value, ctx) => {
  const [prefix, id] = value.split(':');
  const parsed = PartsSchema.safeParse({ prefix, id });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
    }
    return z.NEVER;
  }
  return parsed.data;
});
```

### Prefer

```ts
export const CompoundIdSchema = z
  .string()
  .transform((value, ctx) => {
    const parts = value.split(':');
    if (parts.length !== 2) {
      ctx.addIssue({ code: 'custom', message: 'Expected {prefix}:{id}' });
      return z.NEVER;
    }
    const [prefix, id] = parts;
    return { prefix, id };
  })
  .pipe(PartsSchema);
```

### Why

The transform only splits; `.pipe()` hands the parts to the schema that owns
their rules, so each part's own issue and path reach the 422 body unchanged
without a hand-written re-raise loop.

<sub>Source: <a href="examples/schemas-and-validation.md#type-02-split-then-validate-pipes-into-the-parts-schema">examples/schemas-and-validation.md#type-02-split-then-validate-pipes-into-the-parts-schema</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-02-a-repeated-inline-object-type-becomes-one-named-type</em></summary>

<br>

**TYPE-02 — A repeated inline object type becomes one named type**

Source: PR #3703 (RL-20261027-001)

### Avoid

```ts
private async getMappedItems(args: {
  items: Array<{
    item: EntityDomain;
    decoded: Decoded | null;
  }>;
}): Promise<Array<Item>> {}
// ...the same inline shape repeated in three more signatures
```

### Prefer

```ts
// domain/entities/decoded-entity.entity.ts
export type DecodedEntity<T extends Entity = Entity> = {
  item: T;
  decoded: Decoded | null;
};

private async getMappedItems(args: {
  items: Array<DecodedEntity<EntityDomain>>;
}): Promise<Array<Item>> {}
```

### Why

One named type is one place to change when the pairing grows a field. The
generic parameter lets callers that hold a narrower entity keep that type.

<sub>Source: <a href="examples/schemas-and-validation.md#type-02-a-repeated-inline-object-type-becomes-one-named-type">examples/schemas-and-validation.md#type-02-a-repeated-inline-object-type-becomes-one-named-type</a></sub>

</details>

---

<a id="type-03"></a>
### `TYPE-03` Validate external inputs

> **general** · types · 3 examples · ↩ `RL-20260116-002` · `RL-20260526-001` · `RL-20260527-001` · `RL-20260605-003` · `RL-20260612-001` · `RL-20260624-002` · `RL-20251209-002` · `RL-20260723-004` · `RL-20260729-002` · `RL-20260921-002` · `RL-20261028-006` · `RL-20261123-001` · `RL-20261208-004` · `RL-20261216-001` · `RL-20261216-002`

**📜 Rule**\
Validate token claims, external responses, queued jobs, config strings, and `.every`-style predicate results before use. Predicate return values must be honored — no silent acceptance. Normalize at the validation boundary (e.g. a Zod `.toLowerCase()`/`.transform()`) so consumers receive ready-to-use values instead of repeating normalization per call site, and `.brand<'X'>()` validated value types so a same-shaped raw string cannot bypass the schema. Normalize case on both sides before strict equality of hex/address-like strings. Numeric-string ID schemas reject zero, leading zeros, signs, and floats (`/^[1-9]\d*$/`), integer id params are bounded to their column type (`.positive().max(DB_MAX_SAFE_INTEGER)` for `int4`), and test-data generators must produce values that satisfy the same constraint (`faker.string.numeric()` allows leading zeros). Prefer Zod `.overwrite()` over `.transform()` for type-preserving normalization (dedup, casing) so the schema stays introspectable. Unicode sanitization weighs legitimate-script collateral: strip only the dangerous `Cf` subset (bidi controls), keep or document ZWJ/ZWNJ, fold smart punctuation to ASCII before validation, and give "empty after sanitization" its own message. Defensive fallbacks satisfy the same schema as real values — use the domain's canonical constant (`NULL_ADDRESS`) instead of a truncated literal cast with `as Address`. A transform applied across a batch must not throw on a degenerate-but-legal value (the empty string) and take every other row down with it. Do not weaken a consumer-boundary schema to keep malformed events flowing: a field the event's meaning depends on stays required. Bounds that belong together (start and end) are checked against each other before either is clamped, and a time limit checked before a slow step is checked again after it. A value that goes into a key, a hash or an encryption context is parsed to its stored form first, or the row cannot be found or decrypted again. Parameters meant for a contract are also checked against what that contract refuses (a threshold above the owner count, a repeated or zero owner). An identifier string has a minimum length, since `z.string()` accepts an empty one.

**✅ Check**\
> Are external responses, token claims, queued jobs, and config strings validated and normalized at the boundary (branded where it matters), and is case normalized before strict hex/address equality?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/error-handling.md</code> § <em>type-02-type-03-empty-external-error-strings-normalize-to-absence</em></summary>

<br>

**TYPE-02 / TYPE-03 — Empty external error strings normalize to absence**

Source: PR #2866 (RL-20260116-002)

### Avoid

Returning the empty string as if it were a useful error, or testing for
absence with overly specific equality:

```ts
export const prepareErrorMessage = (error?: string): string | undefined => {
  if (error === undefined || error === '') return undefined;
  const match = error.match(/GS\d{3}/);
  if (!match) return error;
  const mapped = ERROR_MAPPING[match[0]];
  return mapped ?? error; // can be '' if a mapping is empty
};
```

### Prefer

Coalesce empty and undefined at the entry, drop the redundant check, and
keep the return type honest (`string | undefined`):

```ts
export const prepareErrorMessage = (error?: string): string | undefined => {
  if (!error) return undefined;
  const match = error.match(/GS\d{3}/);
  if (!match) return error;
  return ERROR_MAPPING[match[0]] ?? error;
};
```

### Why

When an external error carries no user-facing information (`''`), the
caller wants to render "no message," not an empty string. Pushing the
normalization into the helper keeps the contract simple — every caller
either gets a non-empty string or `undefined`, never both shapes for the
same notion of absence.

<sub>Source: <a href="examples/error-handling.md#type-02-type-03-empty-external-error-strings-normalize-to-absence">examples/error-handling.md#type-02-type-03-empty-external-error-strings-normalize-to-absence</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-03-fallback-values-satisfy-the-same-schema-as-real-values</em></summary>

<br>

**TYPE-03 — Fallback values satisfy the same schema as real values**

Source: PR #2824 (RL-20251209-002)

### Avoid

A placeholder that the address schema would reject, cast into place:

```ts
return {
  before: before ?? ('0x' as Address),
  after: after ?? ('0x' as Address),
}
```

### Prefer

```ts
return {
  before: before ?? NULL_ADDRESS,
  after: after ?? NULL_ADDRESS,
}
```

### Why

`'0x'` is not a 20-byte address, so `AddressSchema` and viem's `getAddress()`
reject it the moment the value is validated or re-parsed downstream — the cast
only defers the failure to a consumer. A defensive default has to be a legal
value of its own type; the domain's canonical constant already is one. Treat
any `as Address` / `as Hex` on a hand-written literal as a sign the value never
passed through a schema.

<sub>Source: <a href="examples/schemas-and-validation.md#type-03-fallback-values-satisfy-the-same-schema-as-real-values">examples/schemas-and-validation.md#type-03-fallback-values-satisfy-the-same-schema-as-real-values</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-03-one-parser-per-payload-parsed-once</em></summary>

<br>

**TYPE-03 — One parser per payload, parsed once**

Source: PR #3445 (RL-20260921-002)

### Avoid

A second reader of the same metadata that parses it to test for `null`,
discards the value, then lets a helper parse it again:

```ts
if (parseQuota(link.metadata, warn) === null) {
  return;
}
const used = await repository.countBySpaceId(spaceId);
if (!hasCapacity(link, used)) {
  // hasCapacity() calls parseQuota(link.metadata) a second time
  throw new ConflictException('Not enough seats');
}
```

### Prefer

```ts
const quota = parseQuota(link.metadata, warn);
if (quota === null) {
  return;
}
const used = await repository.countBySpaceId(spaceId);
if (used > quota) {
  throw new ConflictException('Not enough seats');
}
```

### Why

`parseQuota` is the one place that normalizes the `FEATURE_*` keys, and that
normalization has to match the mapper that reads the same metadata. A second
hand-rolled reader drifted in exactly that way: it only read the uppercase key.
Parse through the shared parser, once, and keep the value.

<sub>Source: <a href="examples/schemas-and-validation.md#type-03-one-parser-per-payload-parsed-once">examples/schemas-and-validation.md#type-03-one-parser-per-payload-parsed-once</a></sub>

</details>

---

<a id="type-04"></a>
### `TYPE-04` DTO matches wire shape

> **general** · types · 5 examples · ↩ `RL-20260520-002` · `RL-20260108-002` · `RL-20251223-001` · `RL-20260602-003` · `RL-20260604-002` · `RL-20260612-006` · `RL-20260703-005` · `RL-20260911-001` · `RL-20261002-002` · `RL-20261002-010` · `RL-20261008-002` · `RL-20261210-002`

**📜 Rule**\
DTO/`@ApiProperty` fields must match the actual wire shape: required vs optional vs nullable; matching enum source; do not hardcode literal-array enums in `@ApiProperty`. Model exact-one alternatives as unions when the wire contract is either/or. Defense-in-depth checks downstream of upstream filters. The DTO's Zod schema must enforce the same bounds the `@ApiProperty` documents (reuse the canonical schema, e.g. `makeNameSchema()`, rather than a looser `z.string().max(...)`), and the DTO class should `implements z.infer<typeof Schema>` so a schema field the DTO lacks fails at compile time (a DTO-only field still compiles, so a removed field leaves both). Branded strings (`Address`) declare `@ApiProperty({ type: String })`; reflection cannot see through the brand. A batch endpoint returns an array of DTO classes extending its single-resource sibling's response (`@ApiOkResponse({ type, isArray: true })`), not a `Record` keyed by runtime ids. Schema-centralization refactors preserve requiredness and bounds exactly, sweep sibling entities that share the field, and call out intentional behavior changes in the PR description. `@ApiPropertyOptional` only when the key can be absent; an always-present nullable field is `@ApiProperty({ nullable: true })`. Outbound requests to internal services are parsed through the endpoint's schema in every flow (symmetric field stripping); pick fields explicitly instead of spreading a wider object into a constructor. `Raw<T>` is an unchecked assertion — verify `T` against the datasource spec's own mock, envelope included, because nothing compiles against it. A distinct thing gets its own `kind` with its own fields, not extra statuses on its neighbour, and two competing facts are both reported instead of the server picking one.

**✅ Check**\
> Do DTO fields match the actual wire shape, with the Zod schema enforcing the documented @ApiProperty bounds and the class implementing z.infer of its schema?

<details>
<summary><strong>💡 Example 1 of 5</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-04-reuse-the-canonical-enum-do-not-hardcode-literal-arrays</em></summary>

<br>

**TYPE-04 — Reuse the canonical enum, do not hardcode literal arrays**

Source: PR #2854 (RL-20251223-001)

### Avoid

Hardcoding the same status string in `@ApiProperty.enum`, `z.literal`, and
the DTO type:

```ts
@ApiProperty({
  enum: ['UNOFFICIAL_FALLBACK_HANDLER'],
})
status!: 'UNOFFICIAL_FALLBACK_HANDLER';

export const UnofficialResultSchema = BaseSchema.extend({
  type: z.literal('UNOFFICIAL_FALLBACK_HANDLER'),
});
```

### Prefer

Define the canonical enum once and reuse it across the schema, the DTO,
and the controller's Swagger metadata:

```ts
export enum ContractStatus {
  UnofficialFallbackHandler = 'UNOFFICIAL_FALLBACK_HANDLER',
  // ...
}

@ApiProperty({ enum: ContractStatus })
status!: ContractStatus;

export const UnofficialResultSchema = BaseSchema.extend({
  type: z.literal(ContractStatus.UnofficialFallbackHandler),
});
```

### Why

Three copies of `'UNOFFICIAL_FALLBACK_HANDLER'` drift independently the
moment the contract changes. The Zod literal, the OpenAPI schema, and the
runtime check should all read from the same source so a renamed value
shows up as a single fix, not three near-misses scattered across modules.

<sub>Source: <a href="examples/schemas-and-validation.md#type-04-reuse-the-canonical-enum-do-not-hardcode-literal-arrays">examples/schemas-and-validation.md#type-04-reuse-the-canonical-enum-do-not-hardcode-literal-arrays</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 5</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-04-use-unions-for-exact-one-dto-shapes</em></summary>

<br>

**TYPE-04 — Use unions for exact-one DTO shapes**

Source: PR #3067 (RL-20260520-002)

### Avoid

Modeling an "address or email, but not both" payload as one loose object plus
cross-field refinement:

```ts
const InviteUserSchema = z
  .object({
    address: AddressSchema.optional(),
    email: z.email().max(255).optional(),
    role: z.enum(getStringEnumKeys(MemberRole)),
    name: NameSchema,
  })
  .superRefine((value, ctx) => {
    if (!value.address && !value.email) {
      ctx.addIssue({ code: 'custom', path: ['address'] });
    }
  });
```

### Prefer

Make the two accepted wire shapes explicit:

```ts
const SharedInviteFields = {
  role: z.enum(getStringEnumKeys(MemberRole)),
  name: NameSchema,
};

const InviteUserSchema = z.union([
  z.object({ address: AddressSchema, ...SharedInviteFields }).strict(),
  z.object({ email: z.email().max(255), ...SharedInviteFields }).strict(),
]);
```

### Why

The union shows the API contract directly, gives better type narrowing to the
service/repository layer, and avoids misleading validation paths such as
pointing an email-only failure at `address`.

<sub>Source: <a href="examples/schemas-and-validation.md#type-04-use-unions-for-exact-one-dto-shapes">examples/schemas-and-validation.md#type-04-use-unions-for-exact-one-dto-shapes</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 5</strong> — <code>examples/schemas-and-validation.md</code> § <em>type-04-strict-enum-schemas-for-internal-boolean-query-params</em></summary>

<br>

**TYPE-04 — Strict enum schemas for internal boolean query params**

Source: PR #2812 (RL-20260123-002)

### Avoid

Accepting any string and post-filtering, then redundantly piping through
`z.boolean()`:

```ts
const BooleanStringDefaultFalseSchema = z
  .string()
  .optional()
  .transform((val) => val === 'true')
  .pipe(z.boolean());
```

### Prefer

Constrain the wire shape to the two valid strings up front; the
`.transform` then has only two cases to handle:

```ts
const BooleanStringDefaultFalseSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((val) => val === 'true');

const BooleanStringDefaultTrueSchema = z
  .enum(['true', 'false'])
  .optional()
  .transform((val) => val !== 'false');
```

### Why

The endpoint is internal, so there is no ecosystem pressure to be lenient
with `''`, `'TRUE'`, or anything else; tightening the wire contract makes
the parser fail fast on garbage instead of quietly coercing it to `false`,
and removes the `.pipe(z.boolean())` belt-and-braces step.

<sub>Source: <a href="examples/schemas-and-validation.md#type-04-strict-enum-schemas-for-internal-boolean-query-params">examples/schemas-and-validation.md#type-04-strict-enum-schemas-for-internal-boolean-query-params</a></sub>

</details>

<details>
<summary><strong>💡 Example 4 of 5</strong> — <code>examples/controllers-and-swagger.md</code> § <em>type-04-route-01-public-params-apply-on-every-code-path-or-are-removed</em></summary>

<br>

**TYPE-04 / ROUTE-01 — Public params apply on every code path or are removed**

Source: PR #2840 (RL-20260108-002)

### Avoid

Accepting `trusted` and `excludeSpam` on the endpoint but silently
ignoring them when one provider path is taken:

```ts
async getSafeOverview({ chain, trusted, excludeSpam }: Args) {
  if (this.providerEnabled(chain)) {
    // provider returns all positions; trusted/excludeSpam ignored
    return this.providerApi.getOverview({ chain });
  }
  return this.legacyApi.getOverview({ chain, trusted, excludeSpam });
}
```

### Prefer

Pick one of:

1. Apply equivalent filtering on the provider path so behaviour matches
   on every chain.
2. Remove the parameter from the public endpoint when it cannot be
   honoured uniformly.
3. If neither is feasible yet, narrow the parameter's scope explicitly
   in the Swagger description and the controller's `@ApiQuery` so
   consumers can see the limitation.

```ts
@ApiQuery({
  name: 'trusted',
  required: false,
  type: Boolean,
  description: 'Restrict to trusted tokens. Ignored on chains served by ' +
               'the portfolio provider.',
})
```

### Why

Filters that work on some chains and not others are an undebuggable
behaviour difference for the consumer — the same query produces different
shapes depending on which chain is queried, and the API documentation
gives no hint. Either honour the param everywhere or stop accepting it.

<sub>Source: <a href="examples/controllers-and-swagger.md#type-04-route-01-public-params-apply-on-every-code-path-or-are-removed">examples/controllers-and-swagger.md#type-04-route-01-public-params-apply-on-every-code-path-or-are-removed</a></sub>

</details>

<details>
<summary><strong>💡 Example 5 of 5</strong> — <code>examples/controllers-and-swagger.md</code> § <em>type-04-a-batch-endpoint-returns-an-array-of-its-siblings-dto</em></summary>

<br>

**TYPE-04 — A batch endpoint returns an array of its sibling's DTO**

Source: PR #3533 (RL-20261002-002)

### Avoid

A record keyed by runtime ids, in a different shape from the per-resource
endpoint, which Swagger cannot model as a class:

```ts
export type GetParentsItemsResponse = Record<
  Parent['uuid'],
  Array<{ chainId: string; address: Address }>
>;
```

### Prefer

```ts
export class GetParentsItemsResponse extends GetParentItemsResponse {
  @ApiProperty({ type: String, description: 'Parent UUID' })
  public readonly parentUuid!: Parent['uuid'];
}

@ApiOkResponse({ type: GetParentsItemsResponse, isArray: true })
@Get('items')
public async getAll(): Promise<Array<GetParentsItemsResponse>> {}
```

### Why

Clients that already read the per-resource endpoint reuse the same parser, and
the response is a documented class instead of an inline schema. An array also
leaves room for pagination later.

<sub>Source: <a href="examples/controllers-and-swagger.md#type-04-a-batch-endpoint-returns-an-array-of-its-siblings-dto">examples/controllers-and-swagger.md#type-04-a-batch-endpoint-returns-an-array-of-its-siblings-dto</a></sub>

</details>

---

<a id="type-05"></a>
### `TYPE-05` Parser generics complete

> **general** · types · ↩ `RL-20260710-006`

**📜 Rule**\
Parser/decode generics include every field the code reads downstream. Thread the expected type through datasource/network generics — a bare `<unknown>` without an adjacent schema parse is a flag.

**✅ Check**\
> Do parser/decode types include every field the code reads?

---

<a id="type-06"></a>
### `TYPE-06` No unsafe casts

> **general** · types · 3 examples · ↩ `RL-20260506-005` · `RL-20260612-004` · `RL-20251209-001` · `RL-20251209-002` · `RL-20260819-001` · `RL-20260821-001` · `RL-20260921-004` · `RL-20261001-007` · `RL-20261008-005` · `RL-20261016-007` · `RL-20261113-002`

**📜 Rule**\
Avoid `as Type` casts that lie to the type system; use `Pick`/`Partial` parameter types and `unknown` with type guards. ConfigurationService generics must match the stored type, including `null`. Implementations keep the interface's declared narrow parameter types (no widening to `QueryDeepPartialEntity`), and payload type aliases derive from schemas (`z.infer<typeof Schema>['payload']`) instead of restating shapes. Type a fold through the `reduce<T>` generic or its seed rather than casting the result `as T`. A value read from configuration and returned to callers repeatedly is copied at the boundary, not left shared because something downstream happens to re-parse it. Build the real platform object (`new Response(null, { status })`) instead of casting a literal to it. Type a parameter to exactly what the method handles (`BinaryFeature`, not the whole `FeatureKey` union) so a caller cannot route in a case the method silently mishandles. Take a type from its source instead of a cast (parse a valid fixture through `HexSchema` rather than `as Hex`), and declare the return type of exported functions, derived from the source of truth where one exists (an ABI). A lint finding caused by an untyped value is fixed by typing the value, not by a suppression comment.

**✅ Check**\
> Did I avoid unsafe casts, `any`, and silent type drift?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/style.md</code> § <em>style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding</em></summary>

<br>

**STYLE-01 / TYPE-06 — Destructuring with the same name shadows the outer binding**

Source: PR #2883 (RL-20260506-005)

### Avoid

Loop control depending on a `let` that the destructure inside the loop
silently shadows:

```ts
let next: string | null = null;
do {
  const page = await api.getPage({ offset });
  const { next, results } = pageSchema.parse(page); // shadows outer `next`
  allItems.push(...results);
  if (next) {
    offset = PaginationData.fromLimitAndOffset(new URL(next)).offset;
  }
} while (next); // outer `next` never reassigned, stays null forever
```

### Prefer

Either rename in the destructure and reassign the outer variable, or
project explicitly so the shadowing cannot happen:

```ts
let next: string | null = null;
do {
  const page = await api.getPage({ offset });
  const { next: nextUrl, results } = pageSchema.parse(page);
  next = nextUrl;
  allItems.push(...results);
  if (next) {
    offset = PaginationData.fromLimitAndOffset(new URL(next)).offset;
  }
} while (next);
```

### Why

The shadowed-`next` bug is invisible in review unless you read both the
declaration and the destructure together — the inner block looks correct
in isolation, and the loop "just runs once" in tests with single-page
fixtures. Renaming in the destructure makes the assignment to the outer
binding explicit and impossible to forget.

<sub>Source: <a href="examples/style.md#style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding">examples/style.md#style-01-type-06-destructuring-with-the-same-name-shadows-the-outer-binding</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/style.md</code> § <em>style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold</em></summary>

<br>

**STYLE-01 / TYPE-06 — Name the accumulator instead of commenting the fold**

Source: PR #2824, #2831 (RL-20251208-002, RL-20251209-001)

### Avoid

A narrating comment kept in place to explain a fold whose accumulator was
never typed:

```ts
// Group issues by severity: map the type to a severity, create the bucket
// if it does not exist yet, then push the issue into it.
const grouped = items
  .filter(({ type }) => FLAGGED_TYPES.includes(type))
  .reduce((acc, { type, description, address }) => {
    const key = SEVERITY_MAP[type]
    if (!acc[key]) {
      acc[key] = []
    }
    acc[key].push({ description, address })
    return acc
  }, {} as Partial<Record<Severity, Array<Issue>>>) as GroupedIssues
```

### Prefer

```ts
const grouped = items
  .filter(({ type }) => FLAGGED_TYPES.includes(type))
  .reduce<GroupedIssues>((groups, { type, description, address }) => {
    const severity = SEVERITY_MAP[type]

    groups[severity] ??= []
    groups[severity].push({ description, address })

    return groups
  }, {})
```

### Why

The comment existed to carry what the code did not say: an untyped
accumulator, a conditional-key push, and a trailing cast to paper over both.
Declaring the accumulator through the `reduce<T>` generic makes the seed and
the result type-check on their own, and `??=` states the create-if-absent step
in one line. Both casts and the comment disappear together. An offer to
"add a comment explaining it step by step" is a restructure request — and a
comment that merely restates the line beneath it is deleted outright.

<sub>Source: <a href="examples/style.md#style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold">examples/style.md#style-01-type-06-name-the-accumulator-instead-of-commenting-the-fold</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/style.md</code> § <em>type-06-type-a-parameter-to-the-subset-the-method-handles</em></summary>

<br>

**TYPE-06 — Type a parameter to the subset the method handles**

Source: PR #3454, #3446 (RL-20260921-004)

### Avoid

A method that only checks `enabled` but accepts every feature kind, metered
ones included:

```ts
assertFeatureGranted(args: {
  spaceId: Space['id'];
  featureKey: FeatureKey; // binary and metered keys alike
}): Promise<void>;
```

### Prefer

Narrow the parameter to the kind the method can judge:

```ts
assertFeatureGranted(args: {
  spaceId: Space['id'];
  featureKey: BinaryFeature;
}): Promise<void>;
```

### Why

A metered feature can be enabled with its quota exhausted. With the wide union,
a future caller passes it, `enabled` is true, and the allowance is silently
bypassed. The narrow type turns that call into a compile error. The same idea
applies to derived values: take the plain input and derive the key inside, so
no caller can hand over a key built the wrong way.

<sub>Source: <a href="examples/style.md#type-06-type-a-parameter-to-the-subset-the-method-handles">examples/style.md#type-06-type-a-parameter-to-the-subset-the-method-handles</a></sub>

</details>

---

## 🌐 general › auth

<a id="auth-05"></a>
### `AUTH-05` Space routes enforce membership before data access

> **general** · auth · 1 example · ↩ `RL-20260520-001` · `RL-20260602-001` · `RL-20260717-002` · `RL-20260921-001` · `RL-20260928-002` · `RL-20261019-001`

**📜 Rule**\
Every space-scoped controller is guarded with `AuthGuard`, accepts the authenticated payload, and verifies space membership/admin authorization in the route service before querying or returning space-owned data. When the membership predicate is a TypeORM `where`, remember an array `where` is OR: every clause must carry the `user: { id }` ownership filter (a single unfiltered clause leaks other spaces, or matches all rows when its scope is undefined). Centralize the predicate in a shared helper and regression-test a non-member requesting a specific space id. A space-owned resource fetched by an opaque upstream id alone (no space in the route) structurally bypasses membership checks — design the upstream contract to map the resource back to the space, or explicitly document the accepted authorization gap in the PR. Sibling routes on one resource share its authorization level: narrowing one (member → admin) narrows every sibling that can start, change, or hand out a way to manage that resource. A workspace-scoped or workspace-charged action takes `spaceId` from the path; the server never picks the workspace itself (such as the lowest id holding the Safe).

**✅ Check**\
> Did this add or change a space-scoped route or its membership `where`? If yes, is it auth-guarded, does the service assert membership/admin before data access, and does every OR clause of the `where` carry the user filter, and do sibling routes on the same resource require the same role?

<details>
<summary><strong>💡 Example</strong> — <code>examples/auth-and-secrets.md</code> § <em>auth-05-every-or-clause-of-a-membership-where-carries-the-user-filter</em></summary>

<br>

**AUTH-05 — Every OR clause of a membership where carries the user filter**

Source: PR #3115 (RL-20260602-001)

### Avoid

```ts
// array where = OR; the third clause has no user filter
where: [
  { user: { id: userId }, status: 'ACTIVE' },
  { user: { id: userId }, status: 'INVITED', inviteExpiresAt: MoreThan(new Date()) },
  { ...(spaceId != null && { space: { id: spaceId } }) }, // matches any/all members
],
```

### Prefer

```ts
const where = activeOrPendingMemberWhere(() => ({
  ...(spaceId != null && { space: { id: spaceId } }),
})); // helper spreads `user: { id: userId }` into every clause
// → [{ user:{id}, status:'ACTIVE', space:{id} }, { user:{id}, status:'INVITED', inviteExpiresAt:MoreThan(now), space:{id} }]
```

### Why

TypeORM treats an array `where` as OR. A clause that omits the `user: { id }` predicate matches members of any space (or every row when its own scope is undefined), turning a membership query into an authorization bypass. Centralize the predicate in a helper so every OR branch carries the ownership filter, and regression-test a non-member requesting a specific space id.

<sub>Source: <a href="examples/auth-and-secrets.md#auth-05-every-or-clause-of-a-membership-where-carries-the-user-filter">examples/auth-and-secrets.md#auth-05-every-or-clause-of-a-membership-where-carries-the-user-filter</a></sub>

</details>

---

## 🌐 general › routes

<a id="route-01"></a>
### `ROUTE-01` Controllers are HTTP boundary

> **general** · routes · 3 examples · ↩ `RL-20260108-002` · `RL-20260108-003` · `RL-20251222-001` · `RL-20260713-003` · `RL-20261113-004`

**📜 Rule**\
Controllers stay at the HTTP boundary: no Provider naming in user-facing copy, no false standards labels (e.g. CAIP-10) the implementation does not satisfy, no domain `Error` for "not found" — throw `NotFoundException`/`ForbiddenException` so the global filter maps to the right status. Wrap parsing/IO inside the adapter's wrap-and-throw boundary. Fastify semantics: 204 sends no body; `null` returns go through `NullResponseInterceptor`; router options restore Express tolerance (`ignoreTrailingSlash`, `maxParamLength` ~2× the longest legitimate id); cookie `maxAge` is seconds (ms TTL config gets schema `.min(1_000)` + clamped conversion); unmatched-route logs use an `'unknown'` sentinel; the listen host is explicit (`0.0.0.0`) since Fastify defaults to localhost. A service method that non-request code also calls takes the domain type, not the route DTO.

**✅ Check**\
> Are controllers only HTTP boundary code?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/controllers-and-swagger.md</code> § <em>route-01-do-not-name-internal-providers-in-user-facing-swagger-copy</em></summary>

<br>

**ROUTE-01 — Do not name internal providers in user-facing Swagger copy**

Source: PR #2840 (RL-20260108-003)

### Avoid

Leaking the internal provider name into the public API documentation:

```ts
@ApiOperation({
  summary: 'Get Safe overview (v2)',
  description:
    'Retrieves an overview of multiple Safes using Zerion portfolio data ' +
    'for enabled chains. Supports cross-chain queries.',
})
```

### Prefer

Describe the contract from the consumer's perspective; let the controller
choose the implementation behind the scenes:

```ts
@ApiOperation({
  summary: 'Get Safe overview (v2)',
  description:
    'Retrieves an overview of multiple Safes across the supported chains.',
})
```

### Why

Provider names are internal infrastructure choices that change without a
contract bump. Documenting them ties consumers to an implementation detail
they should not depend on, and makes it harder to swap the backing source
(or run two side by side) without a noisy public diff.

<sub>Source: <a href="examples/controllers-and-swagger.md#route-01-do-not-name-internal-providers-in-user-facing-swagger-copy">examples/controllers-and-swagger.md#route-01-do-not-name-internal-providers-in-user-facing-swagger-copy</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/controllers-and-swagger.md</code> § <em>route-01-do-not-claim-a-standard-the-implementation-does-not-satisfy</em></summary>

<br>

**ROUTE-01 — Do not claim a standard the implementation does not satisfy**

Source: PR #2840 (RL-20260108-003)

### Avoid

Labelling a parameter as a well-known standard when the format actually
accepted differs:

```ts
@ApiQuery({
  name: 'safes',
  type: String,
  description: 'Comma-separated list of Safe addresses in CAIP-10 format ' +
               '(chainId:address)',
})
```

### Prefer

Describe the format the controller actually parses, in its own words:

```ts
@ApiQuery({
  name: 'safes',
  type: String,
  description: 'Comma-separated list of `chainId:address` pairs',
})
```

### Why

CAIP-10 has a specific shape (`namespace:reference:account_address`).
Accepting `chainId:address` and labelling it CAIP-10 invites consumers to
parse it as the standard, fail on the first edge case, and blame the
spec. Naming the format honestly keeps the contract testable.

<sub>Source: <a href="examples/controllers-and-swagger.md#route-01-do-not-claim-a-standard-the-implementation-does-not-satisfy">examples/controllers-and-swagger.md#route-01-do-not-claim-a-standard-the-implementation-does-not-satisfy</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/controllers-and-swagger.md</code> § <em>type-04-route-01-public-params-apply-on-every-code-path-or-are-removed</em></summary>

<br>

**TYPE-04 / ROUTE-01 — Public params apply on every code path or are removed**

Source: PR #2840 (RL-20260108-002)

### Avoid

Accepting `trusted` and `excludeSpam` on the endpoint but silently
ignoring them when one provider path is taken:

```ts
async getSafeOverview({ chain, trusted, excludeSpam }: Args) {
  if (this.providerEnabled(chain)) {
    // provider returns all positions; trusted/excludeSpam ignored
    return this.providerApi.getOverview({ chain });
  }
  return this.legacyApi.getOverview({ chain, trusted, excludeSpam });
}
```

### Prefer

Pick one of:

1. Apply equivalent filtering on the provider path so behaviour matches
   on every chain.
2. Remove the parameter from the public endpoint when it cannot be
   honoured uniformly.
3. If neither is feasible yet, narrow the parameter's scope explicitly
   in the Swagger description and the controller's `@ApiQuery` so
   consumers can see the limitation.

```ts
@ApiQuery({
  name: 'trusted',
  required: false,
  type: Boolean,
  description: 'Restrict to trusted tokens. Ignored on chains served by ' +
               'the portfolio provider.',
})
```

### Why

Filters that work on some chains and not others are an undebuggable
behaviour difference for the consumer — the same query produces different
shapes depending on which chain is queried, and the API documentation
gives no hint. Either honour the param everywhere or stop accepting it.

<sub>Source: <a href="examples/controllers-and-swagger.md#type-04-route-01-public-params-apply-on-every-code-path-or-are-removed">examples/controllers-and-swagger.md#type-04-route-01-public-params-apply-on-every-code-path-or-are-removed</a></sub>

</details>

---

<a id="route-02"></a>
### `ROUTE-02` Inputs validated at controller

> **general** · routes · ↩ `RL-20260123-002` · `RL-20260609-003` · `RL-20260612-005` · `RL-20260629-001`

**📜 Rule**\
Validate params, query, and body at the controller via Zod schemas and `ValidationPipe`; do not duplicate presence checks in services. Cache-busting params should be booleans with server-generated keys, not unbounded client strings. Identifier-format validation lives in pipes/controllers with one shared error-message constant — repositories assume validated input and never throw HTTP exceptions for format errors. Comma-separated query params treat `''` like an omitted param (`.split(',').filter(Boolean)`). A field is validated once at one boundary — parallel validation layers produce inconsistent 400/422 contracts for the same input. Simple string shapes use `.regex(...)` over a custom `.refine(predicate)`.

**✅ Check**\
> Are params, query, and bodies validated?

---

<a id="route-03"></a>
### `ROUTE-03` Stable empty shapes

> **general** · routes · 2 examples · ↩ `RL-20260114-002` · `RL-20260615-003` · `RL-20260619-004` · `RL-20261019-005`

**📜 Rule**\
Use 403 (not 404) for permission failures with an existing resource. Empty responses use stable empty shapes. Assert membership/authorization before a guarded write — do not encode it in a WHERE clause whose `affected === 0` surfaces as 404 where siblings return 403. "Server has not implemented this" is 501, not 403; error-constructor params are typed with the enum callers pass, not `string`. A 403 does not reveal which ownership or registration check failed (a Safe outside the workspace gets a bare `ForbiddenException()`).

**✅ Check**\
> Do empty responses use stable empty shapes?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/error-handling.md</code> § <em>log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default</em></summary>

<br>

**LOG-01 / ROUTE-03 — Unknown mappings return absence, not a plausible default**

Source: PR #2863 (RL-20260114-002)

### Avoid

Falling back to a plausible-looking default when an external mapping is
missing:

```ts
async getChainIdFromNetwork(networkName: string): Promise<string> {
  const chainId = mappings.nameToChainId[networkName];
  if (!chainId) {
    this.loggingService.warn(
      `Unknown network: "${networkName}", defaulting to Ethereum mainnet (chain ID 1)`,
    );
    return '1';
  }
  return chainId;
}
```

### Prefer

Return `undefined` (or throw, depending on the call site) and let the
caller fall back to the non-provider path or skip the item explicitly:

```ts
async getChainIdFromNetwork(networkName: string): Promise<string | undefined> {
  const chainId = mappings.nameToChainId[networkName];
  if (!chainId) {
    this.loggingService.warn(`Unknown network: "${networkName}"`);
    return undefined;
  }
  return chainId;
}
```

### Why

A "default to mainnet" branch silently ascribes balances and positions to
the wrong chain — the response looks valid, the metric is clean, and the
bug only shows up when a user notices their multi-chain wallet has the
wrong totals. Returning absence forces every caller to handle the
unknown case at the boundary they own.

<sub>Source: <a href="examples/error-handling.md#log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default">examples/error-handling.md#log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/error-handling.md</code> § <em>route-03-a-403-does-not-say-which-check-failed</em></summary>

<br>

**ROUTE-03 — A 403 does not say which check failed**

Source: PR #3450 (RL-20261019-005)

### Avoid

```ts
if (!isInSpace) {
  throw new ForbiddenException('Safe is not registered to this Workspace.');
}
```

### Prefer

```ts
if (!isInSpace) {
  throw new ForbiddenException();
}

// spec
await expect(target.create(request)).rejects.toThrow(new ForbiddenException());
```

### Why

The message tells a caller who may not belong to the workspace which Safes
it holds. The status already says "not allowed"; naming the failed check only
helps someone probing resources they cannot see.

<sub>Source: <a href="examples/error-handling.md#route-03-a-403-does-not-say-which-check-failed">examples/error-handling.md#route-03-a-403-does-not-say-which-check-failed</a></sub>

</details>

---

## 🌐 general › database

<a id="db-01"></a>
### `DB-01` Unique constraint matches lifecycle

> **general** · database · ↩ `RL-20260710-011` · `RL-20261028-004` · `RL-20261204-005`

**📜 Rule**\
Unique constraints, status transitions, and races need lifecycle-aware handling: partial indexes for nullable uniques, deduplication migrations before adding constraints to existing tables, deterministic ordering for fallback rows (NULL + specific) so callers cannot pick non-deterministically. When a feature flag switches storage format (e.g. encryption), uniqueness and other invariants must hold in both modes (complementary partial unique indexes), and a new encrypted column is registered in the field-encryption backfill script (`TABLES`) so rows written during a rollback get encrypted, and reverse migrations pre-check for rows the narrowed column cannot hold. A nullable id gets a partial unique index (`WHERE ... IS NOT NULL`), like its sibling columns.

**✅ Check**\
> Do unique constraints match nullable/lifecycle behavior?

---

<a id="db-02"></a>
### `DB-02` Atomic state transitions

> **general** · database · 2 examples · ↩ `RL-20260602-002` · `RL-20260605-002` · `RL-20260819-002` · `RL-20260826-003` · `RL-20260917-001` · `RL-20261001-006` · `RL-20261009-014` · `RL-20261019-002` · `RL-20261028-002` · `RL-20261113-001` · `RL-20261113-006` · `RL-20261113-008` · `RL-20261210-001` · `RL-20261221-001`

**📜 Rule**\
Multi-step status transitions are atomic (single SQL/ORM bulk call or wrapped transaction); do not loop awaits to mutate N rows. Writes that must commit or roll back together must run on the same outer `EntityManager`/transaction — a find-or-create helper invoked inside a transaction must accept and thread the outer `EntityManager` rather than opening its own, or a later failure leaves orphan committed rows. Conversely, do not wrap a single-statement write in a transaction — one statement is already atomic. A staleness or ordering guard is re-checked inside the lock it protects; a value read before the lock is carried in and re-compared, never trusted. The transaction lives with the use case, expensive I/O (KMS, upstream calls) happens before the lock is taken, and any quantity being enforced on — including the set of rows to lock — is read inside it. Paths that take several row locks follow one order, documented on the lock helpers; a write helper that relies on a caller-held lock takes proof of it in its signature (a `LockedSpace` only the lock returns) and says so in its doc comment. A compensating action reverses the exact record the original wrote, carried forward from the charge — never one resolved again at refund time. A quota is charged only for the side effect that happened: claim the item atomically so a concurrent duplicate neither counts nor acts, and release the slot when the side effect certainly did not happen (RESILIENCE-01). A request refused at one of several limits gives back what it took at the earlier ones. A lease that can expire is fenced: each claim writes a new claim id, and completion updates only the row that still carries it. An advisory lock key is shared by the whole database, so it is a distinctive named constant. Storing an existing record again keeps the first row, its author and its dates.

**✅ Check**\
> Are multi-step state transitions atomic, do helpers called inside a transaction share the outer EntityManager instead of opening their own, and do multi-row locks follow the documented order?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/database-migrations.md</code> § <em>db-02-reverse-the-record-the-charge-wrote-not-a-freshly-resolved-one</em></summary>

<br>

**DB-02 — Reverse the record the charge wrote, not a freshly resolved one**

Source: PR #3437 (RL-20260917-001)

### Avoid

The compensating path resolves the target again, so anything that moved in
between is charged one place and credited another:

```ts
await this.consumeQuota({ spaceId, featureKey, delta })
try {
  await this.provider.submit(payload)
} catch {
  // resolves the grant again — may now be a different period
  await this.refundQuota({ spaceId, featureKey, delta })
}
```

### Prefer

```ts
const consumed = await this.consumeQuota({ spaceId, featureKey, delta })
try {
  await this.provider.submit(payload)
} catch {
  await this.refundQuota(consumed) // { spaceId, period, delta }
}
```

### Why

A webhook advancing the billing period mid-flight left period A charged and
period B credited to −1, so a quota of one permitted two further submissions.
A compensating action must carry forward the identity of what it undoes; any
value it re-derives is a value that can have changed since.

<sub>Source: <a href="examples/database-migrations.md#db-02-reverse-the-record-the-charge-wrote-not-a-freshly-resolved-one">examples/database-migrations.md#db-02-reverse-the-record-the-charge-wrote-not-a-freshly-resolved-one</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/repositories-and-pagination.md</code> § <em>db-02-completion-is-fenced-by-the-claim-it-belongs-to</em></summary>

<br>

**DB-02 — Completion is fenced by the claim it belongs to**

Source: PR #3756 (RL-20261113-006)

### Avoid

```ts
await manager.update(Job, { id, status: 'RUNNING' }, { status: 'DONE' });
```

### Prefer

```ts
const { affected } = await manager.update(
  Job,
  { id, status: 'RUNNING', claimId },
  { status: 'DONE' },
);
return affected === 1;
```

### Why

After the lease expires another worker claims the row. Matching on the status
alone lets the first worker complete a job that the second is still running.

<sub>Source: <a href="examples/repositories-and-pagination.md#db-02-completion-is-fenced-by-the-claim-it-belongs-to">examples/repositories-and-pagination.md#db-02-completion-is-fenced-by-the-claim-it-belongs-to</a></sub>

</details>

---

<a id="db-03"></a>
### `DB-03` No redundant DB trips

> **general** · database · ↩ `RL-20260529-003` · `RL-20260609-004` · `RL-20261001-002` · `RL-20261002-006` · `RL-20261009-009` · `RL-20261113-006` · `RL-20261207-004`

**📜 Rule**\
Avoid redundant reads/writes and no-op DB trips; prefer `SELECT <explicit columns>` over `SELECT *` and extract repeated column lists to a shared constant — except a repository `find` with `loadRelationIds`, where a partial `select` drops the FK column. Read generated/default columns from a write's RETURNING instead of issuing a follow-up `find` — `generatedMaps` on inserts, `raw` on updates (TypeORM leaves `generatedMaps` empty for UPDATE). An encrypted column is selected and decrypted only for callers that read it, since every value costs a KMS call.

**✅ Check**\
> Did I avoid redundant reads/writes and no-op DB trips, including a follow-up find for values the write already returns?

---

<a id="db-04"></a>
### `DB-04` DB errors mapped at write boundary

> **general** · database · ↩ `RL-20261207-005`

**📜 Rule**\
Map uniqueness/constraint errors to domain errors at the repository boundary; include the conflicting key from `driverError.detail` in the message, unless it is the value of an encrypted column.

**✅ Check**\
> Are DB errors mapped at the write boundary?

---

<a id="db-05"></a>
### `DB-05` Migrations agree with code

> **general** · database · 2 examples · ↩ `RL-20260520-003` · `RL-20260506-007` · `RL-20260116-001` · `RL-20260601-001` · `RL-20260604-001` · `RL-20260713-002` · `RL-20261016-009` · `RL-20261019-004`

**📜 Rule**\
Migrations, TypeORM entities, enum transformers, FK/index choices, rollback assumptions, and repository integration tests must agree. Status backfills must preserve the runtime invariants for that status and avoid raw enum ordinals when a narrower predicate is available. Index a column only if a query actually uses it; column max length must equal the validation constant (shared as a named constant between schema and entity, never an inline literal), and an entity column limit changes only together with the migration that enforces it; unique-constraint names follow `UQ_<table>_<field>_<field>`. A migration that joins/compares an address column whose entity uses a checksum transformer (`getAddress()`) must normalize both sides (`LOWER(...)`), or same-address rows stored with different casing fail to match. New product tables use a generated integer surrogate PK with a UNIQUE constraint on the natural key; column value conversion uses TypeORM transformers, not manual mapping in the repository. A column holding members of a closed set is checked against the current set on read, in its transformer, so a retired member never reaches a response. Byte values (hashes, roots) are stored as lowercase `0x` hex text like addresses, not `bytea`.

**✅ Check**\
> Do migrations, entities, indexes, schemas, and tests agree, and do address joins normalize case (LOWER) on both sides when one side is checksum-transformed?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/database-migrations.md</code> § <em>db-05-do-not-use-the-recorded-migration-id-as-an-array-index</em></summary>

<br>

**DB-05 — Do not use the recorded migration `id` as an array index**

Source: PR #2804 (RL-20260506-007)

### Avoid

Slicing the migrations array by the last-run migration's `id`:

```ts
const last = await this.runHistoryRepo.findLastRunMigration();
const pending = migrations.slice(last?.id ?? 0); // id treated as index
for (const migration of pending) {
  await migration.run();
}
```

### Prefer

Filter by `id > last.id` so a non-contiguous numbering (gaps from deleted
deprecated migrations) does not silently truncate the slice:

```ts
const last = await this.runHistoryRepo.findLastRunMigration();
const lastId = last?.id ?? 0;
const pending = migrations.filter((m) => m.id > lastId);
for (const migration of pending) {
  await migration.run();
}
```

And add an integration test that exercises the gap case explicitly: a DB
that recorded `last.id = 15` while the on-disk migrations array has fewer
entries because earlier IDs were deleted.

### Why

The `slice(lastId)` form silently returns an empty array as soon as
deletes leave gaps in the numbering, so already-migrated installations
stop receiving new migrations and the bug only surfaces in production
weeks later. Filtering by `id > lastId` is honest: the slice start is the
ID, not the array position.

<sub>Source: <a href="examples/database-migrations.md#db-05-do-not-use-the-recorded-migration-id-as-an-array-index">examples/database-migrations.md#db-05-do-not-use-the-recorded-migration-id-as-an-array-index</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/database-migrations.md</code> § <em>db-05-migration-metadata-is-reviewed-not-copy-pasted</em></summary>

<br>

**DB-05 — Migration metadata is reviewed, not copy-pasted**

Source: PR #2870 (RL-20260116-001)

### Avoid

Copying a migration template across campaigns and silently flipping a
metadata field that drives reporting/ownership:

```sql
-- migration N — Outreach 5
INSERT INTO outreach (..., team_name, ...) VALUES (..., 'Core Experience', ...);

-- migration N+12 — Outreach 7 (described as "update existing campaign")
INSERT INTO outreach (..., team_name, ...) VALUES (..., 'Wallet', ...);
-- team_name flipped: not an update of the existing campaign anymore
```

### Prefer

When a migration is described as an update of an existing campaign,
preserve the ownership/reporting metadata from the previous migration
unless the change is intentional and called out in the PR description:

```sql
INSERT INTO outreach (..., team_name, ...) VALUES (..., 'Core Experience', ...);
```

If the team really is changing, say so in the PR body and in a comment
above the column, since downstream reports key off this field.

### Why

Migration files are append-only ground truth, and `team_name` style fields
feed dashboards or routing rules that nobody re-reviews. A copy-paste from
a different template is invisible in the diff context but rewrites who
owns the outreach. Reading every metadata column in a migration against
the previous run is cheap; recovering attribution after a release is not.

<sub>Source: <a href="examples/database-migrations.md#db-05-migration-metadata-is-reviewed-not-copy-pasted">examples/database-migrations.md#db-05-migration-metadata-is-reviewed-not-copy-pasted</a></sub>

</details>

---

## 🌐 general › cache

<a id="cache-01"></a>
### `CACHE-01` Multi-step cache writes checked

> **general** · cache · ↩ `RL-20260710-002` · `RL-20260925-002` · `RL-20261119-002` · `RL-20261208-003`

**📜 Rule**\
Redis pipelines and cache marker writes must validate every meaningful result. HTTP cache TTLs derived from multiple Redis caches must use the shortest TTL or no-cache. Invalidation fan-out over independent keys uses `Promise.allSettled` with a per-key warn and does not throw when callers cannot act on the failure; sibling clear methods with identical shape receive the same hardening; tests parameterize over every invalidating event type. A hand-written cache-after-fetch path skips the write when the key was invalidated at or after the fetch started (as `CacheFirstDataSource` does), or an in-flight response re-caches pre-invalidation state. An invalidation marker is written with its full TTL in one atomic step, and is compared with the start of the fetch that produced the value, also when a caller joined a shared in-flight one; an equal timestamp does not fill. A fetch that a newer one has replaced skips its cache write.

**✅ Check**\
> Are multi-step cache/Redis operations fully checked, and does a write after a fetch skip keys invalidated since the fetch started?

---

<a id="cache-02"></a>
### `CACHE-02` Cache keys cover all inputs

> **general** · cache · 3 examples · ↩ `RL-20260121-001` · `RL-20260114-001` · `RL-20251215-001` · `RL-20260703-004` · `RL-20260710-008` · `RL-20260715-001` · `RL-20251210-001` · `RL-20261009-003` · `RL-20261116-002` · `RL-20261116-003` · `RL-20261208-008` · `RL-20261221-002`

**📜 Rule**\
Cache keys must include every input that changes the cached value (filters, flags like `useCircuitBreaker`, chain id, env, fiat-code casing). Bounded in-memory caches and expiry refresh need collision/TTL tests. `JSON.stringify` is not stable for keys; sort or canonicalize, and lowercase hex before hashing it into a key. When the cached value's shape changes, bump the key, version the payload, or invalidate on deploy. Cache-key builders use the same enum constants/defaults as the datasource (`Origin.NATIVE`, not a bare string), and key composition gets tests that differing inputs yield differing keys. Keys share one scannable prefix per resource with the identifier in the `CacheDir` field, never interpolated into the prefix. In-memory get-or-create maps store the creation `Promise` so concurrent callers share in-flight work; failed creations self-evict behind an identity guard, synchronous factory throws become rejections, and the destroy-during-pending branch gets a test. Removing a dimension from a key is followed up the call chain so no caller still passes it. A shared in-flight call is keyed by the cache entry alone, so a parameter that does not change the entry cannot split it. An in-process map is not added in front of reads that Redis already caches: it is per pod and nothing invalidates it.

**✅ Check**\
> Are cache keys, bounded caches, and TTL semantics tested?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/cache.md</code> § <em>cache-02-bump-the-key-when-the-cached-payload-shape-changes</em></summary>

<br>

**CACHE-02 — Bump the key when the cached payload shape changes**

Source: PR #2869 (RL-20260121-001)

### Avoid

Changing the value's shape but keeping the same cache key:

```ts
// before — cached value: { 'ethereum': '1', ... }
const cacheKey = 'zerion_chains:mapping';
const networkToChainId = JSON.parse(await cache.get(cacheKey));

// after — same key, new shape
const cacheKey = 'zerion_chains:mapping';
const { chainIdToName, nameToChainId } = JSON.parse(await cache.get(cacheKey));
// boom: post-deploy reads the OLD payload, chainIdToName is undefined
```

### Prefer

Either bump the key, version the payload, or invalidate on deploy — and
write the migration plan into the PR description so it does not get lost:

```ts
// option 1: bump the key suffix
const cacheKey = 'zerion_chains:mapping:v2';

// option 2: version the payload, fall back when the version is missing
const raw = JSON.parse(await cache.get(cacheKey));
if (raw?.version !== 2) await cache.invalidate(cacheKey);

// option 3: explicit cache invalidation in the deploy/migration step
await cache.invalidate('zerion_chains:mapping');
```

### Why

The old payload lives in Redis for hours after the deploy. Without a key
bump or version field, the new code reads the old shape, accesses
`undefined.something`, and takes balances/positions/portfolio offline for
the cache TTL of every affected user.

<sub>Source: <a href="examples/cache.md#cache-02-bump-the-key-when-the-cached-payload-shape-changes">examples/cache.md#cache-02-bump-the-key-when-the-cached-payload-shape-changes</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/cache.md</code> § <em>cache-02-cache-router-owns-the-field-services-should-not-override</em></summary>

<br>

**CACHE-02 — Cache router owns the field, services should not override**

Source: PR #2863 (RL-20260114-001)

### Avoid

A service overriding the `field` returned by the `CacheRouter` cache
directory:

```ts
// in CacheRouter.getEntityChainsCacheDir
return { key, field: isTestnet ? 'mapping_testnet' : 'mapping' };

// in the service — silently overrides the router's field
const field = isReverse
  ? (isTestnet ? 'mapping_reverse_testnet' : 'mapping_reverse')
  : (isTestnet ? 'mapping_testnet' : 'mapping');
const cached = await this.cacheService.hGet({ ...cacheDir, field });
```

### Prefer

Pass the field-distinguishing arg into the router and let the router own
every field name in the directory:

```ts
// CacheRouter
return {
  key,
  field: this.fieldFor({ isTestnet, isReverse }),
};

// service
const cacheDir = router.getEntityChainsCacheDir({ isTestnet, isReverse });
const cached = await this.cacheService.hGet(cacheDir);
```

### Why

When a service post-mutates the field, the router signature lies — readers
trust `getEntityChainsCacheDir(isTestnet)` to be authoritative, miss the
override branch in the service, and write to the wrong hash field. Routing
all field selection through the router keeps "what lives at this key" in
one place.

<sub>Source: <a href="examples/cache.md#cache-02-cache-router-owns-the-field-services-should-not-override">examples/cache.md#cache-02-cache-router-owns-the-field-services-should-not-override</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/cache.md</code> § <em>cache-02-cache-key-includes-every-input-that-toggles-behavior</em></summary>

<br>

**CACHE-02 — Cache key includes every input that toggles behavior**

Source: PR #2803 (RL-20251215-001)

### Avoid

Building the in-flight request cache key from `(url, options, timeout)`
while the wrapped call also takes a behavior toggle:

```ts
const get = async (url, options, timeout, useCircuitBreaker) => {
  const key = getCacheKey(url, options, timeout); // toggle missing
  if (cache[key]) return cache[key];
  cache[key] = request(url, options, timeout, useCircuitBreaker);
  return cache[key];
};
```

A request issued with `useCircuitBreaker: false` populates the cache; the
next call with `useCircuitBreaker: true` returns the same promise and
silently bypasses the breaker.

### Prefer

Pass every input that changes the wrapped behavior into the key:

```ts
const get = async (url, options, timeout, useCircuitBreaker) => {
  const key = getCacheKey(url, options, timeout, useCircuitBreaker);
  if (cache[key]) return cache[key];
  cache[key] = request(url, options, timeout, useCircuitBreaker);
  return cache[key];
};
```

### Why

In-flight caches dedupe identical work; "identical" must include every
input that toggles a side effect, or the cache turns into a covert
override of the toggle. The same applies to filters (`trusted`,
`excludeSpam`), sync/async modes, or any flag that picks a different
code path inside `request()`.

<sub>Source: <a href="examples/cache.md#cache-02-cache-key-includes-every-input-that-toggles-behavior">examples/cache.md#cache-02-cache-key-includes-every-input-that-toggles-behavior</a></sub>

</details>

---

## 🌐 general › config

<a id="config-01"></a>
### `CONFIG-01` Defaults safe and OSS-generic

> **general** · config · ↩ `RL-20260710-007` · `RL-20260723-002` · `RL-20260922-004` · `RL-20260928-005` · `RL-20261009-004` · `RL-20261116-007`

**📜 Rule**\
Defaults remain conservative and OSS-generic. Dev-only feature flags require both `flag === true` and `CGW_ENV === 'development'`. Never default a base URI to a staging host — deployed environments require it explicitly so a missing env var fails at boot instead of silently talking to staging. New boolean config keys follow the repo's `FF_*` feature-flag naming; existing keys that missed it are not precedent for skipping it. A new flag's comment names its owner (a team or feature, not a ticket number) and the condition for removing it.

**✅ Check**\
> Are defaults safe, minimal, and OSS-generic?

---

<a id="config-02"></a>
### `CONFIG-02` Config fails fast

> **general** · config · 2 examples · ↩ `RL-20260506-004` · `RL-20251219-002` · `RL-20260608-001` · `RL-20260713-002` · `RL-20260714-001` · `RL-20260826-002` · `RL-20261009-004` · `RL-20261221-003`

**📜 Rule**\
Config values and config tests belong in the canonical schema/test locations and fail fast on invalid production input. Validate range bounds (percentages, retries, page sizes); update every `invalidConfiguration` fixture when a new required field is added; reset `process.env.NODE_ENV` mutations in `afterEach`. Predicate-style validators must honor return values. Decorator-time constants need a top-level `process.env` read. Conditionally required env vars extend the shared deployed-env `superRefine` required-fields list with a `requiredWhen` condition — never standalone checks that also fire in local dev — and values a feature needs once enabled are read with `getOrThrow`. Boolean `FF_*` flags parse strictly (`?.toLowerCase() === 'true'`, never `!!`), with a regression test that legacy carried-over values do not enable the flag. Date-shaped config is parsed and validated at startup — a comparison against an `Invalid Date` is false, so a typo silently flips the gate instead of failing — and a gate gets a named domain predicate rather than an inline comparison. Keys that an always-loaded module reads at construction are required in every environment, with a case for a missing and an empty value.

**✅ Check**\
> Does config validation fail at startup?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/configuration.md</code> § <em>config-02-conditionally-required-env-vars-extend-the-deployed-env-required-list</em></summary>

<br>

**CONFIG-02 — Conditionally required env vars extend the deployed-env required list**

Source: PR #3135, #3142 (RL-20260608-001)

### Avoid

A standalone `superRefine` check for the new field, plus validation that
also fires in local development:

```ts
.superRefine((config, ctx) => {
  if (config.FF_FEATURE?.toLowerCase() === 'true' && !config.FEATURE_TOKEN_FILE) {
    ctx.addIssue({
      code: 'custom',
      message: 'is required when the feature is enabled',
      path: ['FEATURE_TOKEN_FILE'],
    });
  }
});
```

### Prefer

One deployed-env-only `superRefine` with a declarative required-fields
list; conditional requirements express themselves as `requiredWhen`:

```ts
.superRefine((config, ctx) => {
  const isDeployedEnv =
    !!config.CGW_ENV && ['production', 'staging'].includes(config.CGW_ENV);
  if (!isDeployedEnv) return;

  for (const {
    field,
    requiredWhen = true,
    message = 'is required in production and staging environments',
  } of [
    { field: 'PROVIDER_API_KEY' },
    {
      field: 'FEATURE_TOKEN_FILE',
      requiredWhen: config.FF_FEATURE?.toLowerCase() === 'true',
      message: 'is required in deployed environments when the feature is enabled',
    },
  ]) {
    if (requiredWhen && !(config as Record<string, unknown>)[field]) {
      ctx.addIssue({ code: 'custom', message, path: [field] });
    }
  }
});
```

Inside the feature module, read values the enabled feature needs with
`getOrThrow` so a deployed misconfiguration fails at startup, not at
first use.

### Why

The deployed-env guard exists so local development runs without
production secrets. A standalone check for a new field either re-fires
locally (defeating the guard) or duplicates the env gating. One
extendable list keeps every conditionally required var in one place,
with per-field conditions and messages.

<sub>Source: <a href="examples/configuration.md#config-02-conditionally-required-env-vars-extend-the-deployed-env-required-list">examples/configuration.md#config-02-conditionally-required-env-vars-extend-the-deployed-env-required-list</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/configuration.md</code> § <em>config-02-validation-requires-what-the-app-needs-to-start</em></summary>

<br>

**CONFIG-02 — Validation requires what the app needs to start**

Source: PR #3996 (RL-20261221-003)

### Avoid

```ts
// AuthModule always loads and calls getOrThrow in a constructor
{ field: 'AUTH_CLIENT_ID', requiredWhen: isDeployed },
```

### Prefer

```ts
{ field: 'AUTH_CLIENT_ID' }, // required in every environment
```

### Why

Otherwise a local start passes validation and then fails on one missing key after
the other, without the list of what is needed.

<sub>Source: <a href="examples/configuration.md#config-02-validation-requires-what-the-app-needs-to-start">examples/configuration.md#config-02-validation-requires-what-the-app-needs-to-start</a></sub>

</details>

---

<a id="config-03"></a>
### `CONFIG-03` TTLs are config

> **general** · config · 2 examples · ↩ `RL-20260506-003` · `RL-20260608-004` · `RL-20260707-003` · `RL-20260911-004` · `RL-20260925-001` · `RL-20260928-001` · `RL-20261016-002`

**📜 Rule**\
TTLs/timeouts/cache settings and environment-specific URLs are configured, not hardcoded (a TODO does not ship). Follow precedents in similar repositories before introducing new hardcoded knobs. A bound that appears in the published contract (Swagger text, generated clients) stays a constant; put the tunability on something the contract does not name. A safety cap with the same value in every environment (a max-pages guard on a loop) stays a named constant. A knob that is dangerous to change (queue attempts, backoff, retention) still follows the config-driven precedent: the danger becomes a `RootConfigurationSchema` bound that fails at boot, no tighter than the safety argument, never a hardcoded exception.

**✅ Check**\
> Are TTLs/timeouts/tunables configured, with dangerous ones bounded in the schema rather than hardcoded (safety caps identical in every environment may stay constants)?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/repositories-and-pagination.md</code> § <em>config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent</em></summary>

<br>

**CONFIG-03 / REUSE-01 — Knobs follow the existing config-driven precedent**

Source: PR #2883 (RL-20260506-003)

### Avoid

Hardcoding a pagination/threshold knob in a new repository when sibling
repositories already read the same kind of value from configuration:

```ts
export class EntityRepository {
  async getAllByOwnerV2(...) {
    // Safety limit to prevent infinite loops
    // todo move to config, similar to chains and contracts repositories?
    const maxSequentialPages = 10;
    // ...
  }
}
```

### Prefer

Inject `IConfigurationService`, follow the precedent (`ChainsRepository`,
`ContractsRepository`) and add the knob to `configuration.ts` plus the
test fixture in the same PR:

```ts
export class EntityRepository {
  private readonly maxSequentialPages: number;

  constructor(
    @Inject(IConfigurationService) configurationService: IConfigurationService,
    /* ... */
  ) {
    this.maxSequentialPages = configurationService.getOrThrow<number>(
      'entity.entitiesByOwner.maxSequentialPages',
    );
  }
}
```

### Why

Hardcoded knobs drift from the rest of the repo as ops needs change —
ChainsRepository can be tuned without a deploy, the new one cannot. The
TODO comment in the diff captures the author's awareness; promote it to a
real config entry now, while the surrounding code is fresh.

<sub>Source: <a href="examples/repositories-and-pagination.md#config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent">examples/repositories-and-pagination.md#config-03-reuse-01-knobs-follow-the-existing-config-driven-precedent</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/configuration.md</code> § <em>config-03-a-dangerous-knob-is-a-schema-bound-not-a-hardcoded-exception</em></summary>

<br>

**CONFIG-03 — A dangerous knob is a schema bound, not a hardcoded exception**

Source: PR #3600 (RL-20261016-002)

### Avoid

```ts
// configuration.ts — no env var, plus an ARCHITECTURE.md exception
queue: {
  // Fixed on purpose: a shorter retention or more attempts can pay a fee twice.
  attempts: 3,
},
```

### Prefer

```ts
// configuration.ts — the queue precedent, current value as the default
queue: {
  attempts: Number.parseInt(process.env.FEATURE_QUEUE_ATTEMPTS ?? `${3}`, 10),
},

// configuration.schema.ts — the safety argument as a boot-time bound
FEATURE_QUEUE_ATTEMPTS: z.coerce.number().int().min(1).max(10).optional(),
FEATURE_QUEUE_REMOVE_ON_FAIL_AGE: z.coerce
  .number()
  .int()
  .min(MIN_RETENTION_SECONDS)
  .optional(),
```

### Why

Every other queue reads its options from env vars, so an exception costs a
guide paragraph and a second pattern to remember. A schema bound keeps the
protection: a value that could pay twice fails at boot. Set the bound by what
it protects (here only a "nothing was paid" error is retried), not tighter.

<sub>Source: <a href="examples/configuration.md#config-03-a-dangerous-knob-is-a-schema-bound-not-a-hardcoded-exception">examples/configuration.md#config-03-a-dangerous-knob-is-a-schema-bound-not-a-hardcoded-exception</a></sub>

</details>

---

<a id="config-04"></a>
### `CONFIG-04` Pinned runtime versions

> **general** · config · ↩ `RL-20260723-001`

**📜 Rule**\
Runtime dependency versions are pinned exactly; do not hardcode contract versions/addresses that exist in `safe-deployments`. Pin the toolchain by integrity hash, not by version alone.

**✅ Check**\
> Are runtime dependencies pinned exactly?

---

<a id="config-05"></a>
### `CONFIG-05` Env metadata matches runtime

> **general** · config · 3 examples · ↩ `RL-20260108-001` · `RL-20251215-003` · `RL-20260619-002` · `RL-20260710-010` · `RL-20260923-002` · `RL-20261009-001` · `RL-20261203-001`

**📜 Rule**\
Toolchain versions, Docker build args, pinned CI actions, and `.env.sample`/`.env.sample.json` required flags should not drift from runtime behavior. Services that must run the same version (the dev and test databases) share one definition — a compose anchor carrying the image — so a bump cannot reach only one. Add new env vars to `.env.sample` in the same PR. Removing env-driven behavior sweeps every env-metadata surface (`.env.sample`, `.env.sample.json`, `.devcontainer/docker-compose.yml`) in the same PR. Per-feature AWS credentials use prefixed env vars (`KMS_AWS_*`, `SES_AWS_*`, `CSV_AWS_*`), never the shared root `AWS_*` pair. A change of where a flag or setting is read from (another Config Service scope) names in the PR what must be configured before the deploy.

**✅ Check**\
> Do tool versions and env metadata match runtime behavior, and do services that must match share one definition?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/configuration.md</code> § <em>change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release</em></summary>

<br>

**CHANGE-04 / CONFIG-05 — Env-var rename keeps the old name as a fallback for one release**

Source: PR #2851 (RL-20260108-001)

### Avoid

Renaming an env var in the configuration loader while the PR description
claims backwards compatibility, and updating only `.env.sample` for the
new name:

```ts
// configuration.ts
features: {
  // was: FF_ZERION_BALANCES_CHAIN_IDS
  zerionBalancesEnabled: !!process.env.FF_ZERION_ENABLED,
},
```

Existing deployments still ship with `FF_ZERION_BALANCES_CHAIN_IDS=...`
in their environment and quietly turn the feature off on the next
release.

### Prefer

Read both names for one release; document the new name as authoritative
in `.env.sample`; remove the legacy fallback only in a follow-up PR:

```ts
// configuration.ts
features: {
  zerionBalancesEnabled:
    process.env.FF_ZERION_ENABLED !== undefined
      ? process.env.FF_ZERION_ENABLED.toLowerCase() === 'true'
      : // legacy, remove next release: a non-empty chain list enabled it
        (process.env.FF_ZERION_BALANCES_CHAIN_IDS ?? '').trim() !== '',
},
```

The new flag parses strictly per CONFIG-02 and wins whenever it is set; the
legacy variable keeps the meaning it had (a chain list, not a boolean) only
until the follow-up PR deletes it.

`.env.sample` lists the new var with the canonical default; the old
name is mentioned in a comment so operators know what to migrate from.

### Why

Env vars are part of the deployed contract. A rename without a fallback
is a silent feature flip on every consumer that did not redeploy with
the new name. Reading both for one release lets operations migrate
during a normal rollout window, after which the legacy branch can be
deleted with a clean PR that only touches the loader.

<sub>Source: <a href="examples/configuration.md#change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release">examples/configuration.md#change-04-config-05-env-var-rename-keeps-the-old-name-as-a-fallback-for-one-release</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/configuration.md</code> § <em>config-05-envsample-comments-document-encoding-and-format-constraints</em></summary>

<br>

**CONFIG-05 — `.env.sample` comments document encoding and format constraints**

Source: PR #2849 (RL-20251215-003)

### Avoid

A bare `KEY=` placeholder in `.env.sample` when the variable has a
non-obvious encoding or format requirement:

```sh
# The API Key to be used. If none is set, balances cannot be retrieved
# using this provider.
# ZERION_API_KEY=
```

### Prefer

Document the encoding/format right next to the variable, so an operator
copying `.env.sample` to `.env` sees the constraint without consulting
the README:

```sh
# The API Key to be used. If none is set, balances cannot be retrieved
# using this provider. Must be the base64-encoded key — see
# https://developers.zerion.io/reference/authentication for details.
# ZERION_API_KEY=
```

### Why

`.env.sample` is the only file most operators read when wiring a fresh
deployment. README references get skimmed; a wrong-shape value (raw key
instead of base64, comma-separated instead of JSON, etc.) silently
disables the feature and the failure mode is "request returns 401" days
later. A one-line comment at the variable closes that gap.

<sub>Source: <a href="examples/configuration.md#config-05-envsample-comments-document-encoding-and-format-constraints">examples/configuration.md#config-05-envsample-comments-document-encoding-and-format-constraints</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/configuration.md</code> § <em>config-05-services-that-must-match-share-one-compose-anchor</em></summary>

<br>

**CONFIG-05 — Services that must match share one compose anchor**

Source: PR #3453 (RL-20261009-001)

### Avoid

Two database services that each carry their own image and startup block,
so a version bump lands on one of them:

```yaml
services:
  db:
    image: postgres:18-alpine
    entrypoint: [/bin/sh, -c, "<install TLS files; exec entrypoint>", sh]
    command: [postgres, -c, ssl=on, -c, hba_file=/db_config/pg_hba.conf]
  db-test:
    image: postgres:14-alpine
    entrypoint: [/bin/sh, -c, "<install TLS files; exec entrypoint>", sh]
    command: [postgres, -c, ssl=on, -c, hba_file=/db_config/pg_hba.conf]
```

### Prefer

```yaml
x-postgres: &postgres
  image: postgres:18-alpine
  entrypoint: [/bin/sh, -c, "<install TLS files; exec entrypoint>", sh]
  command: [postgres, -c, ssl=on, -c, hba_file=/db_config/pg_hba.conf]

services:
  db:
    <<: *postgres
    volumes: [db-data:/var/lib/postgresql, ./db_config/test:/db_config:ro]
  db-test:
    <<: *postgres
    volumes: [./db_config/test:/db_config:ro]
```

### Why

Tests that run on another major than local dev prove less than they appear
to. One anchor makes the image and startup the same by construction. Keep
`volumes` per service: a merge key replaces lists rather than merging them.

<sub>Source: <a href="examples/configuration.md#config-05-services-that-must-match-share-one-compose-anchor">examples/configuration.md#config-05-services-that-must-match-share-one-compose-anchor</a></sub>

</details>

---

## 🌐 general › performance

<a id="perf-01"></a>
### `PERF-01` Batch and parallelize I/O

> **general** · performance · 3 examples · ↩ `RL-20260506-006` · `RL-20260603-001` · `RL-20260619-001` · `RL-20260626-001` · `RL-20260710-011` · `RL-20260723-005` · `RL-20260917-003` · `RL-20260925-001` · `RL-20261001-001` · `RL-20261002-007` · `RL-20261014-002` · `RL-20261116-004` · `RL-20261207-002` · `RL-20261208-007` · `RL-20261216-006`

**📜 Rule**\
Batch repeated DB/API work, cap user limits, and keep independent I/O parallel. `Promise.all` over independent items must use `allSettled` if one failure should not sink the page; likewise a selection added to an existing upstream query is gated to the requests that need it (GraphQL `@include`), so its failure cannot fail reads that worked before. Batched results are paired back to their inputs by id (a `Map`), not by array position; where input and result share no key, a repository test pins the order. Remove event listeners (`res.once`, stream cleanup) to prevent leaks. Objects derived only from constructor-time config (Zod schemas, clients, compiled regexes) are built once in the constructor, not per request. Validate/filter request entries before spending shared external-API rate-limit budget on them. When an inner loop matches on a derived value, precompute it into a map keyed by that value instead of recomputing per candidate. Before parallelizing a chain of guards, check whether rejection order is load-bearing — it decides both what you pay for and which status the caller sees. To stay under an upstream rate limit, run independent calls in config-sized `Promise.all` batches (the shared `batched()` helper), not one at a time; a loop over a rate-limited third party may stay sequential when its callers already run in parallel and a comment at the loop names the limit. A performance change states its measured before and after in the PR description. A client's list that causes one upstream call per entry is deduplicated and bounded inside the service instead of rejected, and nothing about the full list is decided from the bounded part. Use `Promise.all` and let the job retry where a partial result would be stored as complete.

**✅ Check**\
> Did I batch repeated DB/API work, cap user limits, and keep independent I/O parallel (in config-sized batches where an upstream rate-limits), without one part's failure sinking the rest?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/repositories-and-pagination.md</code> § <em>perf-01-extract-the-field-you-actually-need-per-page</em></summary>

<br>

**PERF-01 — Extract the field you actually need per page**

Source: PR #2883 (RL-20260506-006)

### Avoid

Accumulating full upstream objects across paginated requests when only one
field flows downstream:

```ts
const allEntities: Array<EntityV2> = [];
do {
  const { next, results } = EntityPageV2Schema.parse(page);
  allEntities.push(...results); // each EntityV2 carries fields we never use
  // fetch next page using next
} while (next);

return allEntities.map((e) => e.address);
```

### Prefer

Extract the field per page so memory grows only with the values that are
actually returned:

```ts
const allAddresses: Array<Address> = [];
do {
  const { next, results } = EntityPageV2Schema.parse(page);
  for (const entity of results) {
    allAddresses.push(entity.address);
  }
  // fetch next page using next
} while (next);

return allAddresses;
```

### Why

A 10-page response with 200 entities/page holds 2 000 full objects in
memory just to project to addresses at the end. Pushing the projected
field per page keeps the working set proportional to the answer, not to
the upstream's response shape, and shows up immediately when a user has a
deep pagination depth.

<sub>Source: <a href="examples/repositories-and-pagination.md#perf-01-extract-the-field-you-actually-need-per-page">examples/repositories-and-pagination.md#perf-01-extract-the-field-you-actually-need-per-page</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/repositories-and-pagination.md</code> § <em>perf-01-parallelize-independent-lookups-with-promiseall</em></summary>

<br>

**PERF-01 — Parallelize independent lookups with Promise.all**

Source: PR #3131 (RL-20260603-001)

### Avoid

Sequential awaits for lookups that do not depend on each other:

```ts
const members = await this.membersRepository.findAuthorizedMembersOrFail({
  authPayload: args.authPayload,
  spaceId: args.spaceId,
});
const isActiveAdmin = Boolean(
  await this.membersRepository.findActiveAdmin({
    userId: getAuthenticatedUserIdOrFail(args.authPayload),
    spaceId: args.spaceId,
  }),
);
```

### Prefer

One `Promise.all` so the request path pays a single round-trip latency:

```ts
const [members, activeAdmin] = await Promise.all([
  this.membersRepository.findAuthorizedMembersOrFail({
    authPayload: args.authPayload,
    spaceId: args.spaceId,
  }),
  this.membersRepository.findActiveAdmin({
    userId: getAuthenticatedUserIdOrFail(args.authPayload),
    spaceId: args.spaceId,
  }),
]);
const isActiveAdmin = Boolean(activeAdmin);
```

### Why

Each awaited repository call is a database round trip. When the second
lookup does not consume the first's result, sequencing them doubles the
endpoint's latency floor for no benefit; `Promise.all` keeps the
independent I/O concurrent and fails fast on the first rejection.

<sub>Source: <a href="examples/repositories-and-pagination.md#perf-01-parallelize-independent-lookups-with-promiseall">examples/repositories-and-pagination.md#perf-01-parallelize-independent-lookups-with-promiseall</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/repositories-and-pagination.md</code> § <em>perf-01-pair-batched-results-by-id-not-by-position</em></summary>

<br>

**PERF-01 — Pair batched results by id, not by position**

Source: PR #3534 (RL-20261002-007)

### Avoid

```ts
const responses = await this.resolveAll(members.map(({ space }) => space));

return Object.fromEntries(
  members.map(({ space }, index) => [space.uuid, responses[index]]),
);
```

### Prefer

```ts
// resolveAll returns Map<Space['id'], Resolved>
const resolved = await this.resolveAll(members.map(({ space }) => space));

return Object.fromEntries(
  members.flatMap(({ space }) => {
    const entry = resolved.get(space.id);
    return entry ? [[space.uuid, this.toResponse(entry)] as const] : [];
  }),
);
```

### Why

Index pairing is correct only while every step between the input and the
result keeps order and length. A later sort, dedup or filter inside the batch
silently gives one entity another's data. A key lookup cannot misalign.

<sub>Source: <a href="examples/repositories-and-pagination.md#perf-01-pair-batched-results-by-id-not-by-position">examples/repositories-and-pagination.md#perf-01-pair-batched-results-by-id-not-by-position</a></sub>

</details>

---

## 🌐 general › tests

<a id="test-01"></a>
### `TEST-01` Use builders and fakes

> **general** · tests · 2 examples · ↩ `RL-20260506-002` · `RL-20260521-001` · `RL-20260619-005` · `RL-20260624-003` · `RL-20260623-001` · `RL-20260710-003` · `RL-20260707-002` · `RL-20260710-009` · `RL-20261002-001` · `RL-20261009-012` · `RL-20261028-007`

**📜 Rule**\
Tests use `Builder<T>` + `.with(field, value)`, `FakeCacheService`, and project test helpers; instantiate services directly (`new FooService(mockRepo)`) instead of `Test.createTestingModule` for service unit specs; avoid `jest.mock(...)` of unused modules. `Builder.with()` mutates and returns `this`, so build a fresh builder per case — never reuse one mutable builder across multiple cases/assertions, or state leaks and tests pass for the wrong reason. Builder defaults must not randomize across semantically different, behavior-routing values (`faker.helpers.arrayElement([...enum, null])`) — pick one stable valid default and override per test. Builders enforce their own invariants by construction (run the sanitizer inside the builder) — tests must not depend on incidental faker/locale properties. Vitest: `vi.mock` factories referencing outer consts use `vi.hoisted`; `vi.resetAllMocks()` restores spy originals (unlike Jest). Type mocks `as MockedObject<T>` directly — never `as unknown as MockedObject<T>`; assert calls via `toHaveBeenNthCalledWith`, not `.mock.calls` indexing; use `FakeConfigurationService` over ad-hoc config mocks; randomize free inputs with faker but assert contract constants via their exported symbol. Mocked `Raw<T>` network payloads use the `rawify()` helper instead of an `as never` cast. Do not mock internal query-builder chains or other implementation details. Free inputs include the message and status of a mocked error that no assertion reads.

**✅ Check**\
> Did I use builders, fakes, and existing test helpers, and build a fresh builder per case rather than reusing a mutated one?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/testing.md</code> § <em>test-01-use-a-builder-for-repeated-entity-fixtures</em></summary>

<br>

**TEST-01 — Use a builder for repeated entity fixtures**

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

<sub>Source: <a href="examples/testing.md#test-01-use-a-builder-for-repeated-entity-fixtures">examples/testing.md#test-01-use-a-builder-for-repeated-entity-fixtures</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/testing.md</code> § <em>test-01-use-rawify-for-mocked-raw-network-payloads</em></summary>

<br>

**TEST-01 — Use rawify for mocked raw network payloads**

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

<sub>Source: <a href="examples/testing.md#test-01-use-rawify-for-mocked-raw-network-payloads">examples/testing.md#test-01-use-rawify-for-mocked-raw-network-payloads</a></sub>

</details>

---

<a id="test-02"></a>
### `TEST-02` Right test layer (pyramid)

> **general** · tests · 1 example · ↩ `RL-20260506-001` · `RL-20260508-001` · `RL-20260529-004` · `RL-20260810-002` · `RL-20260922-005` · `RL-20261002-003` · `RL-20261112-001` · `RL-20261113-003` · `RL-20261120-003`

**📜 Rule**\
Test business logic with unit tests; test wiring and contracts with integration/e2e. Push negative paths and branch coverage to the lowest layer that can prove the property: schema/zod rules → schema unit (`*.dto.entity.spec.ts` or similar); service/repository branches (auth assertions, affected=0, error mapping) → service/repo unit; route wiring + global filter mappings (`NotFoundException → 404`, `ForbiddenException → 403`, validation → 422) → integration/e2e. End-to-end tests prove wiring once per route, not once per branch — one representative 4xx mapping smoke per route is enough; do not duplicate per-branch negatives at higher layers. Layout still applies: `*.spec.ts` for unit (no Postgres/Redis/RabbitMQ, no Nest bootstrap), `*.integration.spec.ts` for DB/Nest-bootstrapped, `*.e2e-spec.ts` for full HTTP flow. CI does not run `*.e2e-spec.ts`, so a change to a route's status, body or timing greps the e2e specs that call it and fixes them in the same PR. Tests in `src/__tests__/` are reserved for shared resources. Test private methods through public callers; extract a helper if direct testing is required. Decision rule: "Can I test this meaningfully without starting the app, database, network, or framework?" If yes, it is a unit test. A test that restates a constant the same diff introduced proves nothing beyond the tests that exercise it.

**✅ Check**\
> Does each assertion live at the lowest layer that can prove it, did I avoid duplicating the same scenario across unit, integration, and e2e, and did I fix the e2e specs my change breaks, which CI does not run?

<details>
<summary><strong>💡 Example</strong> — <code>examples/testing.md</code> § <em>test-02-suffix-matches-the-test-layer</em></summary>

<br>

**TEST-02 — Suffix matches the test layer**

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

<sub>Source: <a href="examples/testing.md#test-02-suffix-matches-the-test-layer">examples/testing.md#test-02-suffix-matches-the-test-layer</a></sub>

</details>

---

<a id="test-04"></a>
### `TEST-04` Cover security paths

> **general** · tests · 2 examples · ↩ `RL-20260506-004` · `RL-20251223-002` · `RL-20251219-001` · `RL-20260615-001` · `RL-20260826-001` · `RL-20261002-005`

**📜 Rule**\
Security-sensitive paths and error scenarios have explicit negative-path coverage. HTML/free-text user input has sanitizer tests with `<script>` and entity-encoded payloads. Negative authorization tests isolate exactly one denial factor — an ACTIVE non-admin for role checks, a pending member for status checks — so the rejection cannot come from an unrelated condition — and assert the denial message, since a reordered check can return the same status. Positive authorization tests include the least-privileged role that should pass (an ACTIVE `MEMBER`), not only the admin the fixture creates. When the argument for an abstraction is that it prevents a mistake, the enforcement is the test that catches the mistake — a required parameter only forces passing something, not the right thing.

**✅ Check**\
> Are security and negative paths covered, and is the least-privileged allowed role tested?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/testing.md</code> § <em>test-04-when-a-required-field-is-added-to-config-update-every-fixture</em></summary>

<br>

**TEST-04 — When a required field is added to config, update every fixture**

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

<sub>Source: <a href="examples/testing.md#test-04-when-a-required-field-is-added-to-config-update-every-fixture">examples/testing.md#test-04-when-a-required-field-is-added-to-config-update-every-fixture</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/testing.md</code> § <em>test-04-assert-which-check-denied-not-only-the-status</em></summary>

<br>

**TEST-04 — Assert which check denied, not only the status**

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

<sub>Source: <a href="examples/testing.md#test-04-assert-which-check-denied-not-only-the-status">examples/testing.md#test-04-assert-which-check-denied-not-only-the-status</a></sub>

</details>

---

<a id="test-05"></a>
### `TEST-05` Scoped test cleanup

> **general** · tests · 2 examples · ↩ `RL-20251219-002` · `RL-20261123-003`

**📜 Rule**\
Test setup/cleanup is scoped, not global workaround cleanup. `process.env.NODE_ENV` and other env mutations restore in `afterEach`. A helper that polls takes the test's abort signal, so a timed-out test still reaches its cleanup, and teardown works after a setup that failed halfway.

**✅ Check**\
> Is test cleanup scoped and minimal, and does it run after a timeout or a failed setup?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/testing.md</code> § <em>test-05-restore-processenv-and-trim-secret-shaped-strings</em></summary>

<br>

**TEST-05 — Restore `process.env` and trim secret-shaped strings**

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

<sub>Source: <a href="examples/testing.md#test-05-restore-processenv-and-trim-secret-shaped-strings">examples/testing.md#test-05-restore-processenv-and-trim-secret-shaped-strings</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/testing.md</code> § <em>test-05-teardown-survives-a-setup-that-failed-halfway</em></summary>

<br>

**TEST-05 — Teardown survives a setup that failed halfway**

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

<sub>Source: <a href="examples/testing.md#test-05-teardown-survives-a-setup-that-failed-halfway">examples/testing.md#test-05-teardown-survives-a-setup-that-failed-halfway</a></sub>

</details>

---

<a id="test-06"></a>
### `TEST-06` Fixtures fail loudly

> **general** · tests · ↩ `RL-20261130-001`

**📜 Rule**\
Fixtures fail loudly when required deployments/data are absent — no silent skip. A test that scans the source fails on a case it cannot resolve, excludes single files instead of directories, and parses its input inside the test so that a bad file is reported as a failure.

**✅ Check**\
> Do fixtures and source-scanning tests fail loudly instead of silently skipping?

---

<a id="test-07"></a>
### `TEST-07` Pipeline coverage

> **general** · tests · ↩ `RL-20260123-001` · `RL-20260121-001` · `RL-20260114-002`

**📜 Rule**\
Implementation-selection changes (provider, mapper, datasource) need full-pipeline coverage end to end.

**✅ Check**\
> Are routing/precedence pipelines covered end to end?

---

<a id="test-08"></a>
### `TEST-08` Test names match assertions

> **general** · tests · 5 examples · ↩ `RL-20260602-005` · `RL-20260615-002` · `RL-20260702-001` · `RL-20260729-001` · `RL-20260812-001` · `RL-20260907-001` · `RL-20260923-001` · `RL-20260928-003` · `RL-20261002-009` · `RL-20261014-003` · `RL-20261014-008` · `RL-20261113-011` · `RL-20261118-002` · `RL-20261120-004` · `RL-20261207-003` · `RL-20261214-002` · `RL-20261221-005`

**📜 Rule**\
Test descriptions and generated data reflect the actual assertion: `it('should return false when there is no source swap')` not `'when bridging to a different chain'`. Avoid redundant `expect(success).toBe(true); if (success) { ... }`. Fixture values reflect domain semantics even when unasserted — an admin's `invitedBy` is `null`, not a random int. Test helpers are named after the state they produce (`createActiveMember` vs `createPendingMember`), with the same terminology used across specs. Invalid-input fixtures are invalid by construction (a literal or constructive generator), never a random sample that is only usually invalid. Removing a key from a schema does not fail specs that still set it — a stripping parser silently drops it — so grep the old key across specs and fixtures as part of the removal. A negative invariant is asserted negatively and over the whole collection, never by positively asserting some other value at index 0. Test data derives from the source of truth, except when that constant is what the test pins — then the cases are written out literally, with a comment saying why. A test named for a path (a cache hit, a flag-on branch) asserts the precondition that puts it there, with fake clocks set before fixtures that stamp time. When an assertion is about a field, pin that field in the fixture (`.with('flag', true)`) instead of asserting back whatever faker generated; a scenario that needs a value the test configuration randomizes pins it in its config override. `toBeDefined()` on a result does not prove a write: assert the exact result and the call. A test for an error path proves that the request reached that path, because an earlier incomplete mock can produce the same status. A `not.toHaveBeenCalled` proves something only if the request could have reached that call, and `toHaveBeenCalledBefore` compares only the first calls. Where a test proves which row, chain or source was used, every candidate has its own value. An upstream mock that matches by URL alone does not prove what was sent: assert the parameters.

**✅ Check**\
> Do test names, fixtures, and generated data match the assertions and the domain semantics?

<details>
<summary><strong>💡 Example 1 of 5</strong> — <code>examples/testing.md</code> § <em>test-08-assert-a-negative-invariant-negatively-over-the-whole-collection</em></summary>

<br>

**TEST-08 — Assert a negative invariant negatively, over the whole collection**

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

<sub>Source: <a href="examples/testing.md#test-08-assert-a-negative-invariant-negatively-over-the-whole-collection">examples/testing.md#test-08-assert-a-negative-invariant-negatively-over-the-whole-collection</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 5</strong> — <code>examples/testing.md</code> § <em>test-08-pin-the-field-the-assertion-is-about</em></summary>

<br>

**TEST-08 — Pin the field the assertion is about**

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

<sub>Source: <a href="examples/testing.md#test-08-pin-the-field-the-assertion-is-about">examples/testing.md#test-08-pin-the-field-the-assertion-is-about</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 5</strong> — <code>examples/testing.md</code> § <em>test-08-assert-the-parse-succeeded-before-its-value</em></summary>

<br>

**TEST-08 — Assert the parse succeeded before its value**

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

<sub>Source: <a href="examples/testing.md#test-08-assert-the-parse-succeeded-before-its-value">examples/testing.md#test-08-assert-the-parse-succeeded-before-its-value</a></sub>

</details>

<details>
<summary><strong>💡 Example 4 of 5</strong> — <code>examples/testing.md</code> § <em>test-08-pin-a-randomized-test-config-value-the-scenario-needs</em></summary>

<br>

**TEST-08 — Pin a randomized test-config value the scenario needs**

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

<sub>Source: <a href="examples/testing.md#test-08-pin-a-randomized-test-config-value-the-scenario-needs">examples/testing.md#test-08-pin-a-randomized-test-config-value-the-scenario-needs</a></sub>

</details>

<details>
<summary><strong>💡 Example 5 of 5</strong> — <code>examples/testing.md</code> § <em>test-08-give-every-candidate-its-own-value</em></summary>

<br>

**TEST-08 — Give every candidate its own value**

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

<sub>Source: <a href="examples/testing.md#test-08-give-every-candidate-its-own-value">examples/testing.md#test-08-give-every-candidate-its-own-value</a></sub>

</details>

---

<a id="test-09"></a>
### `TEST-09` Cover edges and determinism

> **general** · tests · 4 examples · ↩ `RL-20260123-001` · `RL-20260113-001` · `RL-20251223-002` · `RL-20260615-004` · `RL-20260717-004` · `RL-20251208-003` · `RL-20260810-002` · `RL-20260916-001` · `RL-20260928-004` · `RL-20261009-004` · `RL-20261009-013` · `RL-20261009-015` · `RL-20261014-001` · `RL-20261026-001` · `RL-20261026-007` · `RL-20261113-001` · `RL-20261113-005` · `RL-20261118-001` · `RL-20261119-002` · `RL-20261123-002` · `RL-20261204-001` · `RL-20261204-002` · `RL-20261208-001` · `RL-20261216-005` · `RL-20261221-004` · `RL-20261221-006`

**📜 Rule**\
Edge cases, observability calls, cache invalidation branches, production/default config branches, and deterministic ordering need tests when they are part of the behavior. Cache-invalidation tests pair every cleared-cache assertion with a negative assertion that unrelated caches stay untouched. Merge/dedup precedence tests use distinct objects sharing the same key — identical objects pass under either precedence. Behavior added to one method of a sibling set (`get`/`post`/`delete`) is covered on every sibling, and specs written for an approach abandoned during review are deleted rather than left to pass vacuously. Every gate, scoping filter or safety setting, including a widened gated list (versions, chains, providers) and a framework option read as metadata (`@Processor({ maxStalledCount: 0 })`, a queue's global concurrency), has a case that fails when it is removed — the negative case proving it still rejects, a second owner in a per-owner fixture — not only the positive one. Each factor gets its own case changing exactly that input (`it.each` over the field that differs), so a broken factor cannot hide behind another. A concurrency test proves a call is blocked by observing the lock wait (`pg_stat_activity`), not by a fixed sleep. A claim about upstream behaviour is settled against the host the deployed service resolves (in-cluster), not a curl against the public edge. A check over a list has a case where the bad item is not the first. A comparison with a boundary has a case exactly on it. A changed query param is tested with a missing and an invalid value. When one of two overlapping checks is removed, the one that stays gets its own case. Each write path to an encrypted column has a case whose mock returns a distinct ciphertext, because a passthrough mock hides plaintext.

**✅ Check**\
> Do tests cover edge cases, side effects, and deterministic behavior, and does every gate, filter or safety setting have a case that fails without it?

<details>
<summary><strong>💡 Example 1 of 4</strong> — <code>examples/testing.md</code> § <em>test-09-cover-the-negative-paths-around-safety-critical-extraction</em></summary>

<br>

**TEST-09 — Cover the negative paths around safety-critical extraction**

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

<sub>Source: <a href="examples/testing.md#test-09-cover-the-negative-paths-around-safety-critical-extraction">examples/testing.md#test-09-cover-the-negative-paths-around-safety-critical-extraction</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 4</strong> — <code>examples/testing.md</code> § <em>test-09-prove-a-lock-wait-by-observing-it-not-by-sleeping</em></summary>

<br>

**TEST-09 — Prove a lock wait by observing it, not by sleeping**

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

<sub>Source: <a href="examples/testing.md#test-09-prove-a-lock-wait-by-observing-it-not-by-sleeping">examples/testing.md#test-09-prove-a-lock-wait-by-observing-it-not-by-sleeping</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 4</strong> — <code>examples/testing.md</code> § <em>test-09-a-sum-test-needs-values-that-float-gets-wrong</em></summary>

<br>

**TEST-09 — A sum test needs values that float gets wrong**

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

<sub>Source: <a href="examples/testing.md#test-09-a-sum-test-needs-values-that-float-gets-wrong">examples/testing.md#test-09-a-sum-test-needs-values-that-float-gets-wrong</a></sub>

</details>

<details>
<summary><strong>💡 Example 4 of 4</strong> — <code>examples/testing.md</code> § <em>test-09-a-passthrough-mock-cannot-prove-encryption</em></summary>

<br>

**TEST-09 — A passthrough mock cannot prove encryption**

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

<sub>Source: <a href="examples/testing.md#test-09-a-passthrough-mock-cannot-prove-encryption">examples/testing.md#test-09-a-passthrough-mock-cannot-prove-encryption</a></sub>

</details>

---

## 🌐 general › logging

<a id="log-01"></a>
### `LOG-01` Operational log levels

> **general** · logging · 1 example · ↩ `RL-20260121-001` · `RL-20260114-002` · `RL-20260723-003` · `RL-20260710-001` · `RL-20261001-001` · `RL-20261008-003` · `RL-20261009-002` · `RL-20261116-005` · `RL-20261208-007` · `RL-20261216-003`

**📜 Rule**\
Log levels reflect operational actionability. Expected business outcomes are not `error`. Default-fallback paths log a `warn` and return `undefined`/throw, not a plausible-looking wrong value. A catch that degrades to a default logs why, carrying identifiers but never the sensitive value it failed to decode. Volume decides level as much as actionability: hot worker events and expected success paths are not noisy logs, anything emitted once per queue/AMQP event is `debug`, and new telemetry must be worth its operational cost. An expected rejection of a client request (a cap reached) throws `HttpExceptionNoLog`, with its error label where clients already see that field.

**✅ Check**\
> Are log levels operationally appropriate?

<details>
<summary><strong>💡 Example</strong> — <code>examples/error-handling.md</code> § <em>log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default</em></summary>

<br>

**LOG-01 / ROUTE-03 — Unknown mappings return absence, not a plausible default**

Source: PR #2863 (RL-20260114-002)

### Avoid

Falling back to a plausible-looking default when an external mapping is
missing:

```ts
async getChainIdFromNetwork(networkName: string): Promise<string> {
  const chainId = mappings.nameToChainId[networkName];
  if (!chainId) {
    this.loggingService.warn(
      `Unknown network: "${networkName}", defaulting to Ethereum mainnet (chain ID 1)`,
    );
    return '1';
  }
  return chainId;
}
```

### Prefer

Return `undefined` (or throw, depending on the call site) and let the
caller fall back to the non-provider path or skip the item explicitly:

```ts
async getChainIdFromNetwork(networkName: string): Promise<string | undefined> {
  const chainId = mappings.nameToChainId[networkName];
  if (!chainId) {
    this.loggingService.warn(`Unknown network: "${networkName}"`);
    return undefined;
  }
  return chainId;
}
```

### Why

A "default to mainnet" branch silently ascribes balances and positions to
the wrong chain — the response looks valid, the metric is clean, and the
bug only shows up when a user notices their multi-chain wallet has the
wrong totals. Returning absence forces every caller to handle the
unknown case at the boundary they own.

<sub>Source: <a href="examples/error-handling.md#log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default">examples/error-handling.md#log-01-route-03-unknown-mappings-return-absence-not-a-plausible-default</a></sub>

</details>

---

<a id="log-04"></a>
### `LOG-04` Structured logs and asError

> **general** · logging · 2 examples · ↩ `RL-20251222-001` · `RL-20251219-001` · `RL-20261113-010` · `RL-20261120-002` · `RL-20261130-003`

**📜 Rule**\
Structured logs use `LogType`; caught values use `asError`. Internal error/exception messages do not flow into user-facing API response fields. Errors thrown from infrastructure include identifying context (which Safe, chainId, constraint key). Every way an input can be invalid, a body that is not JSON included, logs the same monitored `LogType`. A library's error message can contain its input (viem prints calldata), so log a fixed message and the error class for input that must stay out of the logs. A missing setting found at request time throws a `DataSourceError` with a status, not a plain `Error` that ends as a 500.

**✅ Check**\
> Did I use structured log types and error normalization helpers?

<details>
<summary><strong>💡 Example 1 of 2</strong> — <code>examples/error-handling.md</code> § <em>style-01-log-04-internal-errors-do-not-leak-into-user-responses</em></summary>

<br>

**STYLE-01 / LOG-04 — Internal errors do not leak into user responses**

Source: PR #2856 (RL-20251222-001)

### Avoid

Forwarding the raw caught error into the user-facing response field, and
shipping the temporary `console.log` left over from local debugging:

```ts
const request_id = response.headers.get(REQUEST_ID_HEADER) ?? undefined;

// TODO: remove logging after adding Blockaid error mapping:
console.log('!!!! data:', data);

try {
  // ...
} catch (error) {
  return this.failedAnalysisResponse(
    error instanceof Error ? error.message : String(error),
  );
}
```

### Prefer

Map known internal failures to a generic user-facing response and log
the raw cause through the structured logger; leave `console.log` out of
merged code:

```ts
const request_id = response.headers.get(REQUEST_ID_HEADER) ?? undefined;

try {
  // ...
} catch (error) {
  this.loggingService.error({ type: LogType.AnalysisFailure, cause: asError(error) });
  return this.failedAnalysisResponse();
}
```

### Why

A raw HTTP error or stack trace surfacing in an analysis response gives
the consumer information they cannot act on, and routinely leaks internal
hostnames or upstream error codes. Catch-and-log keeps the diagnostic
information in a place we can mine; the response stays at the boundary's
contract.

<sub>Source: <a href="examples/error-handling.md#style-01-log-04-internal-errors-do-not-leak-into-user-responses">examples/error-handling.md#style-01-log-04-internal-errors-do-not-leak-into-user-responses</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 2</strong> — <code>examples/auth-and-secrets.md</code> § <em>sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys</em></summary>

<br>

**SEC-02 / LOG-04 — Sensitive request material never appears raw in logs or cache keys**

Source: PR #2829 (RL-20251219-001)

### Avoid

Building a cache key by stringifying the entire request, then logging
that stringified value as-is for diagnostics:

```ts
const key = JSON.stringify({ url, ...requestInit });
this.loggingService.info({ msg: 'cache lookup', key });
// `key` contains the Authorization header in plaintext
```

### Prefer

Hash the stringified key before storing or logging, and assert that no
log path emits the raw `requestInit` (including headers and body):

```ts
const rawKey = JSON.stringify({ url, ...requestInit });
const key = hashSha1(rawKey); // cache key, also what we log
this.loggingService.info({ msg: 'cache lookup', key });
```

When that path also has to log a URL or method for diagnostics, log only
those fields explicitly — never the whole `requestInit`.

### Why

`Authorization` is the obvious risk, but a stringified `requestInit`
also carries cookies, session tokens, and bodies. Hashing turns the
material into an opaque identifier suitable for both lookup and
diagnostics. A test that asserts `loggingService.info` is called with
fields that do not include `Authorization` keeps the contract pinned.

<sub>Source: <a href="examples/auth-and-secrets.md#sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys">examples/auth-and-secrets.md#sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys</a></sub>

</details>

---

## 🌐 general › security

<a id="sec-01"></a>
### `SEC-01` Validate redirect targets

> **general** · security · ↩ `RL-20260717-001` · `RL-20261207-001`

**📜 Rule**\
Redirect and callback targets are strictly validated for protocol, domain, credentials, and ports. URL parameters forwarded to third-party hosted flows (`returnUrl` on checkout/session endpoints) are redirect targets — validate through the shared redirect helper (`resolveAndValidateRedirectUrl`), never a bare `z.url()`. A placeholder that the server fills in a client's URL is also replaced in its percent-encoded form.

**✅ Check**\
> Are redirect and callback targets strictly validated?

---

<a id="sec-02"></a>
### `SEC-02` Bounded sensitive fields

> **general** · security · 3 examples · ↩ `RL-20251219-001` · `RL-20260604-003` · `RL-20261016-010` · `RL-20261019-006` · `RL-20261208-004` · `RL-20261221-006`

**📜 Rule**\
Secrets, unverified payloads, encrypted material, and sensitive response fields are bounded and explicitly selected. Job IDs and externally exposed IDs are random UUIDs, not sequential. Filenames in shared object stores include a uniqueness suffix beyond a timestamp. Predicates that use `if (a && !a.flag)` must model the "doesn't exist" branch explicitly. Flags that persist request payloads to external/third-party services default to the least-retentive option (`save_if_fails`, not `save: true`). User-submitted rows are bounded in count and lifetime: a table whose rows serve a purpose that ends ships with its pruning.

**✅ Check**\
> Are secrets, unverified payloads, and sensitive fields bounded and explicitly selected?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/auth-and-secrets.md</code> § <em>sec-02-default-headers-come-first-caller-headers-override</em></summary>

<br>

**SEC-02 — Default headers come first, caller headers override**

Source: PR #2829 (RL-20251219-001)

### Avoid

Spreading the caller's headers first, then setting `Authorization` last
so the caller can never override the default:

```ts
function withAuth(args: TArgs): TArgs {
  return {
    ...args,
    networkRequest: {
      ...args.networkRequest,
      headers: {
        ...(args.networkRequest?.headers ?? {}),
        Authorization: `Bearer ${this.apiKey}`, // wins, always
      },
    },
  };
}
```

### Prefer

Put the default first; the caller's headers spread on top so a per-request
`Authorization` (or content-type, etc.) wins when explicitly passed:

```ts
function withAuth(args: TArgs): TArgs {
  return {
    ...args,
    networkRequest: {
      ...args.networkRequest,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        ...(args.networkRequest?.headers ?? {}),
      },
    },
  };
}
```

### Why

The decorator's job is to add a default, not to mandate it. Callers
that genuinely need to send a different `Authorization` (a debugging
session, a follow-up call carrying a delegated token) cannot. Reversing
the spread order keeps the default in place for every normal call while
leaving an explicit override path open.

<sub>Source: <a href="examples/auth-and-secrets.md#sec-02-default-headers-come-first-caller-headers-override">examples/auth-and-secrets.md#sec-02-default-headers-come-first-caller-headers-override</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/auth-and-secrets.md</code> § <em>sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys</em></summary>

<br>

**SEC-02 / LOG-04 — Sensitive request material never appears raw in logs or cache keys**

Source: PR #2829 (RL-20251219-001)

### Avoid

Building a cache key by stringifying the entire request, then logging
that stringified value as-is for diagnostics:

```ts
const key = JSON.stringify({ url, ...requestInit });
this.loggingService.info({ msg: 'cache lookup', key });
// `key` contains the Authorization header in plaintext
```

### Prefer

Hash the stringified key before storing or logging, and assert that no
log path emits the raw `requestInit` (including headers and body):

```ts
const rawKey = JSON.stringify({ url, ...requestInit });
const key = hashSha1(rawKey); // cache key, also what we log
this.loggingService.info({ msg: 'cache lookup', key });
```

When that path also has to log a URL or method for diagnostics, log only
those fields explicitly — never the whole `requestInit`.

### Why

`Authorization` is the obvious risk, but a stringified `requestInit`
also carries cookies, session tokens, and bodies. Hashing turns the
material into an opaque identifier suitable for both lookup and
diagnostics. A test that asserts `loggingService.info` is called with
fields that do not include `Authorization` keeps the contract pinned.

<sub>Source: <a href="examples/auth-and-secrets.md#sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys">examples/auth-and-secrets.md#sec-02-log-04-sensitive-request-material-never-appears-raw-in-logs-or-cache-keys</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/schemas-and-validation.md</code> § <em>sec-02-a-request-array-from-a-closed-set-is-capped-at-the-sets-size</em></summary>

<br>

**SEC-02 — A request array from a closed set is capped at the set's size**

Source: PR #3613 (RL-20261016-010)

### Avoid

```ts
export const Features = ['FEATURE_A'] as const;
export const FeatureSchema = z.enum(Features);

export const FeaturesSchema = z.array(FeatureSchema);
```

### Prefer

```ts
export const FeaturesSchema = z
  .array(FeatureSchema)
  .max(Features.length);
```

### Why

Every element is already checked against the set, but without a maximum the
endpoint still parses an arbitrarily long body before rejecting it. A list of
distinct members can never be longer than the set, so the set's size is the
natural bound.

<sub>Source: <a href="examples/schemas-and-validation.md#sec-02-a-request-array-from-a-closed-set-is-capped-at-the-sets-size">examples/schemas-and-validation.md#sec-02-a-request-array-from-a-closed-set-is-capped-at-the-sets-size</a></sub>

</details>

---

<a id="sec-03"></a>
### `SEC-03` CI and dependency intake are privilege boundaries

> **general** · security · ↩ `RL-20260807-001` · `RL-20260810-001`

**📜 Rule**\
A workflow holding write scopes or `id-token: write` never checks out or executes pull-request-head content — read the PR through the API (`gh pr view`/`gh pr diff`) so untrusted code never reaches the runner, and never trust a moving ref like `refs/pull/N/head`, which a force-push can swap between trigger and checkout. Agent/tool allowlists are pinned to the triggering PR number rather than left open (`gh pr comment:*`). Dependency intake gates (`npmMinimalAgeGate`, `enableHardenedMode`, `--immutable`) are not bypassed wholesale: no wildcard package pre-approval, in-house scopes included, since a compromised publish token then reaches CI immediately instead of after the cooling-off window.

**✅ Check**\
> Does this change touch a privileged workflow, an agent tool allowlist, or a dependency-intake gate? If so, does untrusted PR content stay off the runner, are tool scopes pinned, and is no install gate bypassed?

---

## 🌐 general › cache

<a id="cache-03"></a>
### `CACHE-03` Cached payload shape is canonical once

> **general** · cache · 3 examples · ↩ `RL-20260128-001` · `RL-20260123-001` · `RL-20260121-001` · `RL-20260114-001` · `RL-20261016-006` · `RL-20261216-004`

**📜 Rule**\
Cache readers and writers must agree whether payloads are raw upstream data or normalized domain data; document expiry-only caches that have no invalidation hook. A read that polls for a state change goes through the uncached client (`getUncachedApi`); a cached read, a cached not-found included, hides the change for its TTL. Data is cached without an invalidation only when it can no longer change; a state that may still flip (an order that just expired) waits for a settling time first.

**✅ Check**\
> Did this add or change a cached datasource payload? If yes, is normalization applied exactly once and are invalidation/expiry semantics documented?

<details>
<summary><strong>💡 Example 1 of 3</strong> — <code>examples/cache.md</code> § <em>cache-03-document-expiry-only-caches-at-the-call-site</em></summary>

<br>

**CACHE-03 — Document expiry-only caches at the call site**

Source: PR #2882 (RL-20260128-001)

### Avoid

Caching upstream data with no invalidation hook and no comment explaining
that the only freshness lever is TTL:

```ts
async getEntityByOwnerV2(args: ...): Promise<...> {
  const cacheDir = this.cacheRouter.getEntityByOwnerV2CacheDir(args);
  return this.dataSource.getFromCache({ cacheDir, url, expireTimeSeconds });
}
```

### Prefer

State the cache contract inline so the next reader knows there is no
invalidation path and that staleness is bounded by the TTL only:

```ts
async getEntityByOwnerV2(args: ...): Promise<...> {
  // No upstream hook invalidates this endpoint, so the cache lives until
  // entitiesExpirationTimeSeconds expires. Match the pattern on getEntityByOwner.
  const cacheDir = this.cacheRouter.getEntityByOwnerV2CacheDir(args);
  return this.dataSource.getFromCache({ cacheDir, url, expireTimeSeconds });
}
```

### Why

Expiry-only caches look identical to invalidation-backed ones at the call
site. Without the comment, the next change touching upstream behavior tends
to assume "the cache will be flushed on the next event," ships, and the
incident report is "stale data for up to N seconds." The comment makes the
contract explicit.

<sub>Source: <a href="examples/cache.md#cache-03-document-expiry-only-caches-at-the-call-site">examples/cache.md#cache-03-document-expiry-only-caches-at-the-call-site</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 3</strong> — <code>examples/cache.md</code> § <em>cache-03-normalize-cached-payloads-exactly-once</em></summary>

<br>

**CACHE-03 — Normalize cached payloads exactly once**

Source: PR #2864 (RL-20260123-001)

### Avoid

Normalizing in both the writer and the reader paths so the cache hit
applies the transform a second time:

```ts
// writer — fetched from API, normalized, cached
const raw = await fetch(...);
const normalized = normalize(raw);     // negates loan values
await cache.set(key, JSON.stringify(normalized));
return map(normalized);

// reader — also normalizes
const cached = JSON.parse(await cache.get(key));
const normalized = normalize(cached);  // double-negates on cache hit
return map(normalized);
```

### Prefer

Pick one side. Cache the normalized shape and trust it on read, or cache
the raw shape and normalize on every read:

```ts
// option A: cache the normalized shape, do not re-normalize
const cached = JSON.parse(await cache.get(key));
return map(cached);

// option B: cache the raw shape, normalize at every read
const raw = JSON.parse(await cache.get(key));
return map(normalize(raw));
```

### Why

Two transforms in the same pipeline are an order-dependent footgun. On a
cache miss the cached value is normalized once; on a cache hit it is
normalized twice. Loan balances flip sign, totals diverge from the items,
and the bug only reproduces under cache-warm conditions.

<sub>Source: <a href="examples/cache.md#cache-03-normalize-cached-payloads-exactly-once">examples/cache.md#cache-03-normalize-cached-payloads-exactly-once</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 3</strong> — <code>examples/cache.md</code> § <em>cache-03-cache-a-state-only-once-it-is-settled</em></summary>

<br>

**CACHE-03 — Cache a state only once it is settled**

Source: PR #3983 (RL-20261216-004)

### Avoid

```ts
const isCacheable = FINAL_STATUSES.has(order.status); // expired may still be filled
```

### Prefer

```ts
const isCacheable =
  order.status === 'fulfilled' ||
  (FINAL_STATUSES.has(order.status) &&
    nowInSeconds() > order.validTo + settledAfterSeconds);
```

### Why

A settlement that is in flight when the order expires can still fill it. Nothing
clears this cache, so the wrong status would stay for its whole lifetime.

<sub>Source: <a href="examples/cache.md#cache-03-cache-a-state-only-once-it-is-settled">examples/cache.md#cache-03-cache-a-state-only-once-it-is-settled</a></sub>

</details>

---

## 📂 cache

<a id="cache-04"></a>
### `CACHE-04` Upstream reads cached and cleared with their source

> cache · 1 example · ↩ `RL-20261110-001` · `RL-20261110-002` · `RL-20261209-001`

**📜 Rule**\
A new route that calls an upstream on every request ships with its cache (`CacheRouter` key, TTL from config) in the same PR, or stays behind its own default-off feature flag until the cache lands. A cache built over data another cache already holds (a per-Space queue page over per-Safe queues) is cleared everywhere that source is cleared: the same hook events and any eager clear on a CGW write path (`deleteTransaction`). A request does not clear a shared cache before it is known to be valid: read the cached value first, and clear and read again only when it can be stale, within a window from config.

**✅ Check**\
> Does a new upstream-backed route have a cache, or a default-off flag until it does, and is a derived cache cleared on every path that clears its source?

<details>
<summary><strong>💡 Example</strong> — <code>examples/cache.md</code> § <em>cache-04-read-first-clear-only-what-can-be-stale</em></summary>

<br>

**CACHE-04 — Read first, clear only what can be stale**

Source: PR #3853 (RL-20261209-001)

### Avoid

```ts
await repository.clearState(safe); // also for requests that are rejected below
const state = await repository.getState(safe);
```

### Prefer

```ts
let state = await repository.getState(safe);
if (!state.has(root) && executedWithin(tx, indexerLagSeconds)) {
  await repository.clearState(safe);
  state = await repository.getState(safe);
}
```

### Why

The cache is shared. A client that repeats a rejected request would keep it empty
for every other reader.

<sub>Source: <a href="examples/cache.md#cache-04-read-first-clear-only-what-can-be-stale">examples/cache.md#cache-04-read-first-clear-only-what-can-be-stale</a></sub>

</details>

---

## 🌐 general › data

<a id="data-01"></a>
### `DATA-01` Aggregates match returned items and signed values

> **general** · data · 1 example · ↩ `RL-20260113-001` · `RL-20260612-002` · `RL-20260717-004` · `RL-20261026-003` · `RL-20261028-005` · `RL-20261117-002` · `RL-20261208-001` · `RL-20261208-009`

**📜 Rule**\
Totals, dust filters, and aggregate fields must be computed from the same filtered items returned to clients and must preserve meaningful signed values such as debt. Pagination next/previous links derive from the clamped/normalized limit and offset actually used in the query (normalize the cursor via `setCursor`/`PaginationData`), never from the raw client cursor. Map-spread dedup keeps the LAST entry per key — when merging sources by id, put the preferred source last (or make precedence explicit). Records merged or matched across sources are keyed by their full natural key (the row's unique key, e.g. `(guard, root)`), never a part of it, and a batch that can repeat a key is deduplicated once, before any side effect. Money is summed as exact decimals, never as `Number`. The newest record with some property is queried for, not searched in a list that is already limited.

**✅ Check**\
> Did this add filtering, aggregate totals, pagination links, or a merge/match of records by key? If yes, are totals and links based on the items/values actually returned or queried, and are records keyed by their full natural key and deduplicated before side effects?

<details>
<summary><strong>💡 Example</strong> — <code>examples/repositories-and-pagination.md</code> § <em>data-01-build-page-links-from-clamped-pagination-values</em></summary>

<br>

**DATA-01 — Build page links from clamped pagination values**

Source: PR #3163 (RL-20260612-002)

### Avoid

Clamping the query but building links from the raw route URL:

```ts
const limit = Math.min(args.paginationData.limit, MAX_LIMIT);
const offset = Math.max(args.paginationData.offset, 0);
const [rows, count] = await this.repository.findPage({ limit, offset });

return {
  count,
  next: buildNextPageURL(args.routeUrl, count)?.toString() ?? null,
  previous: buildPreviousPageURL(args.routeUrl)?.toString() ?? null,
};
```

### Prefer

Normalize the cursor to the values actually queried before building links:

```ts
const limit = Math.min(args.paginationData.limit, MAX_LIMIT);
const offset = Math.max(args.paginationData.offset, 0);
const [rows, count] = await this.repository.findPage({ limit, offset });

const normalizedUrl = setCursor(args.routeUrl, new PaginationData(limit, offset));
return {
  count,
  next: buildNextPageURL(normalizedUrl, count)?.toString() ?? null,
  previous: buildPreviousPageURL(normalizedUrl)?.toString() ?? null,
};
```

### Why

`buildNextPageURL` re-reads `limit`/`offset` from the URL's cursor. With a
raw `?cursor=limit=500` against a 250-row set, only 100 rows are returned
but `500 + 0 < 250` is false, so `next` is `null` and the client silently
stops paging. Links must describe the page that was actually served.

<sub>Source: <a href="examples/repositories-and-pagination.md#data-01-build-page-links-from-clamped-pagination-values">examples/repositories-and-pagination.md#data-01-build-page-links-from-clamped-pagination-values</a></sub>

</details>

---

<a id="data-02"></a>
### `DATA-02` Absence is proven, not assumed

> **general** · data · 1 example · ↩ `RL-20261118-003` · `RL-20261118-004` · `RL-20261009-002` · `RL-20261208-007` · `RL-20261209-001` · `RL-20261216-003`

**📜 Rule**\
A missing answer is read as "none" only when the source that would know has answered. When a primary source fails with a 429, a 5xx or a timeout, a "not found" from the fallback does not replace that failure: the caller gets the primary's error. Only a 404 of the source itself means that the record does not exist; any other error leaves the status unknown. An indexer runs behind the chain, so a check that acts on an absence (delete, reject, report as not started) also looks at the transactions executed since.

**✅ Check**\
> Does code that acts on a missing record know that the source answered and had time to see it?

<details>
<summary><strong>💡 Example</strong> — <code>examples/error-handling.md</code> § <em>data-02-a-failed-primary-read-wins-over-the-fallbacks-404</em></summary>

<br>

**DATA-02 — A failed primary read wins over the fallback's 404**

Source: PR #3774 (RL-20261118-003)

### Avoid

```ts
return await queue.get(id).catch(() => history.get(id)); // 404 when queue is down
```

### Prefer

```ts
try {
  return await queue.get(id);
} catch (queueError) {
  return await history.get(id).catch((error) => {
    throw isUnavailable(queueError) ? queueError : error; // 429 or 5xx
  });
}
```

### Why

The queue may hold the item. Its failure means "unknown", and a 404 tells the
client that the item does not exist.

<sub>Source: <a href="examples/error-handling.md#data-02-a-failed-primary-read-wins-over-the-fallbacks-404">examples/error-handling.md#data-02-a-failed-primary-read-wins-over-the-fallbacks-404</a></sub>

</details>

---

## 📂 transactions

<a id="tx-01"></a>
### `TX-01` Decode what the transaction executes

> transactions · 1 example · ↩ `RL-20261026-005` · `RL-20261120-001` · `RL-20261207-006` · `RL-20261218-001`

**📜 Rule**\
A decoded call counts as a transaction's effect only when the transaction performs it: unpack a MultiSend batch only when the Safe delegatecalls an official MultiSend or MultiSendCallOnly deployment (`getAllMultiSendDeployments`), and never decide by the calldata selector alone. Specs build that exact outer operation and target. A batch is decoded completely or rejected as invalid input: re-encode the result and compare it byte for byte, before any step classifies the batch. An empty or truncated batch is not a harmless one. A hash named in calldata (`approveHash`) is compared with the hash computed from the transaction it stands for before anything is stored under it. A value that the Safe signed (a recipient) is shown from the decoded calldata; a third party's status API fills only status fields.

**✅ Check**\
> Does code that reads a queued or executed transaction's effect check its operation and target against official deployments, not only the calldata selector, and does it reject a batch that does not decode completely?

<details>
<summary><strong>💡 Example</strong> — <code>examples/schemas-and-validation.md</code> § <em>tx-01-reject-a-batch-that-does-not-decode-completely</em></summary>

<br>

**TX-01 — Reject a batch that does not decode completely**

Source: PR #3818 (RL-20261120-001)

### Avoid

```ts
const calls = decoder.mapMultiSendTransactions(data); // stops at the first error
return calls.every(isAllowed);
```

### Prefer

```ts
const calls = decoder.mapMultiSendTransactions(data);
if (calls.length === 0 || encodeMultiSend(calls) !== data.toLowerCase()) {
  throw new InvalidMultiSendError();
}
return calls.every(isAllowed);
```

### Why

A tolerant decoder returns what it read before the error. The checks then pass
on a part of the batch, while the whole batch is what gets executed.

<sub>Source: <a href="examples/schemas-and-validation.md#tx-01-reject-a-batch-that-does-not-decode-completely">examples/schemas-and-validation.md#tx-01-reject-a-batch-that-does-not-decode-completely</a></sub>

</details>

---

## 📂 resilience

<a id="resilience-01"></a>
### `RESILIENCE-01` Resilience policy semantics

> resilience · 5 examples · ↩ `RL-20251215-002` · `RL-20260626-002` · `RL-20260818-001` · `RL-20260917-002` · `RL-20260924-001` · `RL-20261016-003` · `RL-20261113-008` · `RL-20261118-003`

**📜 Rule**\
Circuit breakers, retries, and rate limiters classify failures intentionally (include network/timeout errors, not only HTTP 5xx); scope policy keys per-service (hostname or service base URL), not per full URL; do not record policy-blocked attempts as policy failures; distinguish absolute timestamps from durations in stale-cleanup math; and keep the error type observed by callers consistent regardless of whether the policy path is taken. When adding a throwing call inside an existing try/catch, extend the catch's rethrow list so intentional domain errors (e.g. `LimitReachedError` → 429) are not re-wrapped into 5xx. Fail-open plus a manual recovery path is two mechanisms for one job: a non-blocking automation fails loudly instead, and removing the recovery path means revisiting the fail-open. A caller that compensates needs "rejected" separated from "outcome unknown": only a 4xx answer releases a reservation, while a timeout, a 5xx or an unreadable 2xx keeps it; one error funnel per layer serves callers that only fail, not callers that undo. Trip and recovery thresholds are asymmetric on purpose: HALF_OPEN closes only after the full consecutive-success threshold, never the reduced reopen threshold — check the failure rates upstreams actually show before retuning either. Every outbound call is bounded by a timeout, scripts included, and one layer owns retries: an SDK client called from a retrying job sets `maxAttempts: 1` (the SES client precedent). Once the main write is committed, a failing follow-up step is logged and the created id is still returned, since a 5xx invites a duplicate; a step that can be retried is idempotent, and an item counts as done only after its write succeeded.

**✅ Check**\
> For new resilience code: did I list the failure types I count, scope the key per-service, leave blocked-by-policy out of the failure counter, and make sure the policy-on path throws the same error type as the policy-off path?

<details>
<summary><strong>💡 Example 1 of 5</strong> — <code>examples/resilience.md</code> § <em>resilience-01-classify-failures-and-scope-the-policy-key</em></summary>

<br>

**RESILIENCE-01 — Classify failures and scope the policy key**

Source: PR #2803 (RL-20251215-002)

### Avoid

Counting only HTTP 5xx as failures, and using the full URL as the breaker
key so each endpoint trips independently:

```ts
const circuit = circuitBreaker.getOrRegisterCircuit(url);
try {
  return await request(url, options, timeout);
} catch (error) {
  if (error instanceof NetworkResponseError && error.response.status >= 500) {
    circuitBreaker.recordFailure(circuit);
  }
  // network errors / timeouts never trip the breaker
  // separate breaker for /api/v1/owners vs /api/v1/safes — same upstream
  throw error;
}
```

### Prefer

Key by service hostname; classify network errors and timeouts as
failures alongside 5xx so the breaker reflects upstream health:

```ts
const circuitName = new URL(url).hostname;
try {
  return await request(url, options, timeout);
} catch (error) {
  const isFailure =
    (error instanceof NetworkResponseError && error.response.status >= 500) ||
    error instanceof NetworkRequestError; // timeouts, DNS, connection refused
  if (isFailure) {
    const circuit = circuitBreaker.getOrRegisterCircuit(circuitName);
    circuitBreaker.recordFailure(circuit);
  }
  throw error;
}
```

### Why

A breaker keyed per URL only opens when one endpoint of a service fails
repeatedly, while the rest of the service's endpoints keep dogpiling
the same down upstream. Counting only 5xx misses the worst real-world
failure mode — the upstream that times out or refuses connections — so
the breaker never opens against a fully unresponsive service.

<sub>Source: <a href="examples/resilience.md#resilience-01-classify-failures-and-scope-the-policy-key">examples/resilience.md#resilience-01-classify-failures-and-scope-the-policy-key</a></sub>

</details>

<details>
<summary><strong>💡 Example 2 of 5</strong> — <code>examples/resilience.md</code> § <em>resilience-01-do-not-count-policy-blocked-attempts-as-policy-failures</em></summary>

<br>

**RESILIENCE-01 — Do not count policy-blocked attempts as policy failures**

Source: PR #2803 (RL-20251215-002)

### Avoid

Recording every exception in the wrapped path, including the breaker's
own "blocked" exception, as a downstream failure:

```ts
try {
  circuitBreaker.canProceedOrFail(circuitName);
  return await request(url, options, timeout);
} catch (error) {
  if (
    (error instanceof NetworkResponseError && error.response.status >= 500) ||
    error instanceof NetworkRequestError ||
    error instanceof CircuitBreakerException // blocked, not a failure
  ) {
    circuitBreaker.recordFailure(circuitName);
  }
  throw error;
}
```

### Prefer

Treat the breaker's own block as the breaker's mechanism, not as new
evidence of upstream failure:

```ts
try {
  circuitBreaker.canProceedOrFail(circuitName);
  return await request(url, options, timeout);
} catch (error) {
  const isDownstreamFailure =
    (error instanceof NetworkResponseError && error.response.status >= 500) ||
    error instanceof NetworkRequestError;
  if (isDownstreamFailure) {
    circuitBreaker.recordFailure(circuitName);
  }
  throw error;
}
```

### Why

Counting blocked attempts as failures keeps `lastFailureTime` updating
forever, so stale-cleanup never runs and the breaker stays open across
the entire stale window even after the upstream has recovered. It also
inflates failure metrics with events that, by definition, never reached
the upstream.

<sub>Source: <a href="examples/resilience.md#resilience-01-do-not-count-policy-blocked-attempts-as-policy-failures">examples/resilience.md#resilience-01-do-not-count-policy-blocked-attempts-as-policy-failures</a></sub>

</details>

<details>
<summary><strong>💡 Example 3 of 5</strong> — <code>examples/resilience.md</code> § <em>resilience-01-stale-cleanup-multiplies-durations-not-timestamps</em></summary>

<br>

**RESILIENCE-01 — Stale-cleanup multiplies durations, not timestamps**

Source: PR #2803 (RL-20251215-002)

### Avoid

Multiplying an absolute timestamp (epoch milliseconds) by a buffer
factor when computing a stale-bound:

```ts
const staleNextAttemptTime =
  circuit.metrics.nextAttemptTime
    ? circuit.metrics.nextAttemptTime * STALE_BUFFER_FACTOR
    : Date.now();
// nextAttemptTime is e.g. 1734567890000 — multiplying by 2 lands in 2077
```

### Prefer

Multiply only the duration; add the result to the timestamp:

```ts
const bufferMs = circuit.config.timeoutMs * STALE_BUFFER_FACTOR;
const staleNextAttemptTime = circuit.metrics.nextAttemptTime
  ? circuit.metrics.nextAttemptTime + bufferMs
  : Date.now();
```

### Why

A timestamp times a constant is a date in the far future; the
`now < staleNextAttemptTime` check is then always true, so OPEN circuits
never get cleaned up and the in-memory map grows monotonically. The bug
is invisible in unit tests that mock `Date.now()` to a small value.

<sub>Source: <a href="examples/resilience.md#resilience-01-stale-cleanup-multiplies-durations-not-timestamps">examples/resilience.md#resilience-01-stale-cleanup-multiplies-durations-not-timestamps</a></sub>

</details>

<details>
<summary><strong>💡 Example 4 of 5</strong> — <code>examples/resilience.md</code> § <em>resilience-01-error-type-stays-consistent-across-the-policy-boundary</em></summary>

<br>

**RESILIENCE-01 — Error type stays consistent across the policy boundary**

Source: PR #2803 (RL-20251215-002)

### Avoid

Pulling URL parsing (or any other wrapper-only step) outside the
boundary that wraps and rethrows raw errors as the framework's typed
error:

```ts
function withCircuitBreaker(url: string, options: RequestInit) {
  if (!useCircuitBreaker) {
    return request(url, options); // wraps URL errors as NetworkRequestError
  }

  const { hostname } = new URL(url); // raw TypeError on malformed URL
  // ...
}
```

### Prefer

Keep the wrapping boundary the same regardless of the flag — either
parse inside `request()` or wrap the parse in the same `try/catch`
that produces `NetworkRequestError`:

```ts
function withCircuitBreaker(url: string, options: RequestInit) {
  try {
    const circuitName = new URL(url).hostname;
    if (!useCircuitBreaker) return request(url, options);
    circuitBreaker.canProceedOrFail(circuitName);
    return await request(url, options);
  } catch (error) {
    throw asNetworkError(error);
  }
}
```

### Why

Callers'`catch` handlers branch on the framework's typed errors. A flag
that flips a raw `TypeError` through to the caller breaks every error
handler that assumed `NetworkRequestError | NetworkResponseError`, and
the breakage only shows up when a malformed URL slips in.

<sub>Source: <a href="examples/resilience.md#resilience-01-error-type-stays-consistent-across-the-policy-boundary">examples/resilience.md#resilience-01-error-type-stays-consistent-across-the-policy-boundary</a></sub>

</details>

<details>
<summary><strong>💡 Example 5 of 5</strong> — <code>examples/resilience.md</code> § <em>resilience-01-recovery-keeps-the-full-threshold</em></summary>

<br>

**RESILIENCE-01 — Recovery keeps the full threshold**

Source: PR #3484 (RL-20260924-001)

### Avoid

Closing a HALF_OPEN circuit on the reduced threshold that is meant for
reopening:

```ts
// effectiveThreshold: the reduced HALF_OPEN reopen threshold
if (circuit.metrics.consecutiveSuccesses >= effectiveThreshold) {
  // close the circuit
}
```

### Prefer

```ts
if (circuit.metrics.consecutiveSuccesses >= this.config.threshold) {
  // close the circuit
}
```

### Why

With `threshold` 20 and a 50% half-open percentage, the reduced threshold closes
the circuit after 10 successes. The configured threshold then only matters for
the first trip. The reduced value exists to reopen quickly. Recovery should stay
strict. Before retuning either value, check the failure rates the upstreams
actually show: here they were failing about 40% of requests, so staying open
was correct.

<sub>Source: <a href="examples/resilience.md#resilience-01-recovery-keeps-the-full-threshold">examples/resilience.md#resilience-01-recovery-keeps-the-full-threshold</a></sub>

</details>

---
