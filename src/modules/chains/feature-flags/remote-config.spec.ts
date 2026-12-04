// SPDX-License-Identifier: FSL-1.1-MIT
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { faker } from '@faker-js/faker';
import { z } from 'zod';

const REPO_ROOT = path.join(__dirname, '../../../..');
const SOURCE_DIR = path.join(REPO_ROOT, 'src');
// FeatureFlagService passes its featureKey parameter through, so it reads no flag of its own.
const FLAG_SERVICE_FILE = path.relative(
  SOURCE_DIR,
  path.join(__dirname, 'feature-flag.service.ts'),
);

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
        scope: z.enum(['GLOBAL', 'PER_CHAIN', 'EXCLUDE_CHAINS']),
        enabled: z.boolean(),
        defaultChains: z.array(z.string().regex(/^[0-9]+$/)).optional(),
      })
      .refine((feature) => {
        return feature.scope !== 'GLOBAL' || !feature.defaultChains?.length;
      }, 'A GLOBAL feature has no defaultChains'),
  ),
});

const declaration: unknown = JSON.parse(
  readFileSync(path.join(REPO_ROOT, 'remote-config.json'), 'utf-8'),
);

const sources = new Map(
  readdirSync(SOURCE_DIR, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => !/\.(spec|e2e-spec)\.ts$/.test(file))
    .filter((file) => !file.split(path.sep).includes('__tests__'))
    .filter((file) => file !== FLAG_SERVICE_FILE)
    .map((file) => [file, readFileSync(path.join(SOURCE_DIR, file), 'utf-8')]),
);

// A flag key is the last argument of isFeatureEnabled() or of chain.features.includes().
const keyArguments = [...sources].flatMap(([file, source]) => {
  return [
    ...source.matchAll(/\.isFeatureEnabled\(([^)]*)\)/g),
    ...source.matchAll(/\.features\.includes\(([^)]*)\)/g),
  ].map(([, args]) => {
    const values = args.split(',').map((arg) => arg.trim());
    return { file, argument: values.filter(Boolean).at(-1) ?? '' };
  });
});

function findConstant(file: string, name: string): string | undefined {
  const source = sources.get(file) ?? '';
  return new RegExp(`const ${name} = '([A-Z0-9_]+)'`).exec(source)?.[1];
}

function findImportedFile(file: string, name: string): string | undefined {
  const source = sources.get(file) ?? '';
  const pattern = `import \\{[^}]*\\b${name}\\b[^}]*\\} from '#/([^']+)'`;
  const modulePath = new RegExp(pattern).exec(source)?.[1];
  return modulePath ? `${path.join(...modulePath.split('/'))}.ts` : undefined;
}

// A constant key is resolved in the file that reads it, or in the file it imports it from.
function resolveKey(args: {
  file: string;
  argument: string;
}): string | undefined {
  const literal = /^'([A-Z0-9_]+)'$/.exec(args.argument);
  if (literal) {
    return literal[1];
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(args.argument)) {
    return undefined;
  }
  const local = findConstant(args.file, args.argument);
  const importedFile = findImportedFile(args.file, args.argument);
  return (
    local ??
    (importedFile ? findConstant(importedFile, args.argument) : undefined)
  );
}

const readKeys = new Set(
  keyArguments.map(resolveKey).filter((key) => key !== undefined),
);

function getDeclaredKeys(): Array<string> {
  return DeclarationSchema.parse(declaration).features.map(
    (feature) => feature.key,
  );
}

function declarationWith(scope: string, defaultChains: Array<string>): unknown {
  return {
    $schema: './remote-config.schema.json',
    service: 'CGW',
    features: [
      {
        key: faker.string.alpha({ length: 8, casing: 'upper' }),
        description: faker.lorem.sentence(),
        scope,
        enabled: true,
        defaultChains,
      },
    ],
  };
}

describe('CGW remote-config declaration', () => {
  it('matches the declaration schema', () => {
    expect(DeclarationSchema.safeParse(declaration).error).toBeUndefined();
  });

  it('accepts an EXCLUDE_CHAINS feature that lists the chains where it is off', () => {
    const result = DeclarationSchema.safeParse(
      declarationWith('EXCLUDE_CHAINS', [faker.string.numeric(5)]),
    );

    expect(result.error).toBeUndefined();
  });

  it('rejects a GLOBAL feature with defaultChains', () => {
    const result = DeclarationSchema.safeParse(
      declarationWith('GLOBAL', [faker.string.numeric(5)]),
    );

    expect(result.success).toBe(false);
  });

  it('has no duplicate feature keys', () => {
    const declaredKeys = getDeclaredKeys();
    expect(new Set(declaredKeys).size).toBe(declaredKeys.length);
  });

  it('reads every flag with a string literal or a string constant key', () => {
    const unresolved = keyArguments.filter((arg) => !resolveKey(arg));
    expect(unresolved).toEqual([]);
  });

  it('declares every flag that the source reads', () => {
    const declaredKeys = getDeclaredKeys();
    const undeclared = [...readKeys].filter((key) => {
      return !declaredKeys.includes(key);
    });
    expect(undeclared).toEqual([]);
  });

  it('reads every declared flag in the source', () => {
    const unread = getDeclaredKeys().filter((key) => !readKeys.has(key));
    expect(unread).toEqual([]);
  });
});
