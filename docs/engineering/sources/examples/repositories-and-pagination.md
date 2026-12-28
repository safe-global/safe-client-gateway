<!--
  SPDX-License-Identifier: FSL-1.1-MIT
 -->

# Repository & Pagination Examples

Concrete `Avoid` / `Prefer` shapes lifted from CGW PR review feedback. See
`../rules.json` for the durable rules.

## REUSE-01 — Derive version lists from safe-deployments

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

## CONFIG-03 / REUSE-01 — Knobs follow the existing config-driven precedent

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

## PERF-01 — Extract the field you actually need per page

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

## PERF-01 — Parallelize independent lookups with Promise.all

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

## DATA-01 — Build page links from clamped pagination values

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

## PERF-01 — Pair batched results by id, not by position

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

## REUSE-01 — A single-item read delegates to its batch variant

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

## REUSE-01 — Rows scoped the same way share one predicate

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

## DB-02 — Completion is fenced by the claim it belongs to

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
