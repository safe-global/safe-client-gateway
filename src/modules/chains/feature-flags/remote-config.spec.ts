// SPDX-License-Identifier: FSL-1.1-MIT
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const REPO_ROOT = path.join(__dirname, '../../../..');
const SOURCE_DIR = path.join(REPO_ROOT, 'src');
// FeatureFlagService passes its featureKey parameter through, so it reads no flag of its own.
const FLAG_SERVICE_DIR = path.relative(SOURCE_DIR, __dirname);

// Mirrors remote-config.schema.json; zod cannot load its if/then rule for GLOBAL.
const DeclarationSchema = z.strictObject({
  $schema: z.string(),
  service: z.literal('CGW'),
  features: z.array(
    z
      .strictObject({
        key: z
          .string()
          .regex(/^[A-Z0-9_]+$/)
          .max(255),
        description: z.string().min(1).max(255),
        scope: z.enum(['GLOBAL', 'PER_CHAIN']),
        enabled: z.boolean(),
        defaultChains: z.array(z.string().regex(/^[0-9]+$/)).optional(),
      })
      .refine((feature) => {
        return feature.scope === 'PER_CHAIN' || !feature.defaultChains?.length;
      }, 'A GLOBAL feature has no defaultChains'),
  ),
});

const declaration: unknown = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'remote-config.json'), 'utf-8'),
);

const sources = readdirSync(SOURCE_DIR, { recursive: true, encoding: 'utf-8' })
  .filter((file) => file.endsWith('.ts'))
  .filter((file) => !/\.(spec|e2e-spec)\.ts$/.test(file))
  .filter((file) => !file.split(path.sep).includes('__tests__'))
  .filter((file) => path.dirname(file) !== FLAG_SERVICE_DIR)
  .map((file) => readFileSync(path.join(SOURCE_DIR, file), 'utf-8'));

const constants = new Map(
  sources.flatMap((source) => {
    return [
      ...source.matchAll(/const ([A-Z][A-Z0-9_]*) = '([A-Z0-9_]+)'/g),
    ].map(([, name, value]): [string, string] => [name, value]);
  }),
);

// A flag key is the last argument of isFeatureEnabled() or of chain.features.includes().
const keyArguments = sources.flatMap((source) => {
  return [
    ...source.matchAll(/\.isFeatureEnabled\(([^)]*)\)/g),
    ...source.matchAll(/\.features\.includes\(([^)]*)\)/g),
  ].map(([, args]) => {
    const values = args.split(',').map((arg) => arg.trim());
    return values.filter(Boolean).at(-1) ?? '';
  });
});

function resolveKey(argument: string): string | undefined {
  const literal = /^'([A-Z0-9_]+)'$/.exec(argument);
  return literal ? literal[1] : constants.get(argument);
}

const readKeys = new Set(
  keyArguments.map(resolveKey).filter((key) => key !== undefined),
);

describe('CGW remote-config declaration', () => {
  const declaredKeys = DeclarationSchema.parse(declaration).features.map(
    (feature) => feature.key,
  );

  it('matches the declaration schema', () => {
    expect(DeclarationSchema.safeParse(declaration).error).toBeUndefined();
  });

  it('has no duplicate feature keys', () => {
    expect(new Set(declaredKeys).size).toBe(declaredKeys.length);
  });

  it('reads every flag with a string literal or a string constant key', () => {
    const unresolved = keyArguments.filter((arg) => !resolveKey(arg));
    expect(unresolved).toEqual([]);
  });

  it('declares every flag that the source reads', () => {
    const undeclared = [...readKeys].filter((key) => {
      return !declaredKeys.includes(key);
    });
    expect(undeclared).toEqual([]);
  });

  it('reads every declared flag in the source', () => {
    const unread = declaredKeys.filter((key) => !readKeys.has(key));
    expect(unread).toEqual([]);
  });
});
