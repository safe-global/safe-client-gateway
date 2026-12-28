<!--
  SPDX-License-Identifier: FSL-1.1-MIT
 -->

# Schemas and Validation Examples

Concrete `Avoid` / `Prefer` shapes lifted from CGW PR review feedback. See
`../rules.json` for the durable rules.

## TYPE-04 — Reuse the canonical enum, do not hardcode literal arrays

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

## MOD-04 — Do not export symbols that are not consumed externally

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

## MOD-04 — Do not export private intermediate schemas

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

## TYPE-04 — Strict enum schemas for internal boolean query params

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

## TYPE-04 — Use unions for exact-one DTO shapes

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

## TYPE-03 — Fallback values satisfy the same schema as real values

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

## TYPE-03 — One parser per payload, parsed once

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

## TYPE-02 — Split-then-validate pipes into the parts schema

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

## SEC-02 — A request array from a closed set is capped at the set's size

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

## TYPE-02 — A repeated inline object type becomes one named type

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

## TX-01 — Reject a batch that does not decode completely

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
