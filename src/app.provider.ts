// SPDX-License-Identifier: FSL-1.1-MIT

import { parse as parseQuerystring } from 'node:querystring';
import fastifyCookie from '@fastify/cookie';
import type { INestApplication } from '@nestjs/common';
import { VersioningType } from '@nestjs/common';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import type { SwaggerDocumentOptions } from '@nestjs/swagger';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { limitShutdownTime } from '#/app.shutdown';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { SAFE_HEADER_PREFIX } from '#/datasources/network/safe-request-id-header.helper';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';

export function configureVersioning(app: INestApplication): void {
  app.enableVersioning({
    type: VersioningType.URI,
  });
}

// Mirrors the units accepted by the `bytes` library that Express' body-parser
// used, so a previously valid limit keeps parsing post-migration.
const BODY_LIMIT_UNITS = {
  b: 1,
  kb: 1024,
  mb: 1024 ** 2,
  gb: 1024 ** 3,
  tb: 1024 ** 4,
  pb: 1024 ** 5,
} as const;

type BodyLimitUnit = keyof typeof BODY_LIMIT_UNITS;

// Express route-matching defaults that Fastify does not replicate out of the
// box. Exported so tests exercise the same routing behaviour as production.
export const FASTIFY_ROUTER_OPTIONS = {
  // Express matched routes regardless of a trailing slash; Fastify does not
  // by default. Preserve the previous behaviour so `/path/` keeps resolving
  // to the `/path` handler instead of returning 404.
  ignoreTrailingSlash: true,
  // Express imposed no limit on route parameter length, but Fastify defaults
  // to 100, which 404s composite ids such as
  // `multisig_<address>_<safeTxHash>` (~118 chars). 256 is ~2× the longest
  // legitimate id, which is sufficient without admitting kilobyte-long segments.
  maxParamLength: 256,
};

type FastifyAdapterConfiguration = {
  bodyLimit?: string;
  trustProxy: string;
};

export function parseTrustProxy(value: string): string | boolean {
  if (!/^[0-9]+$/.test(value)) {
    return value;
  }
  if (Number.parseInt(value, 10) === 0) {
    return false;
  }
  throw new Error(
    `Invalid trust proxy hop count: ${value}. Set trusted subnets or presets instead, e.g. 'loopback, uniquelocal'.`,
  );
}

export function parseBodyLimit(value: string | undefined): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  if (/^[0-9]+$/.test(normalized)) {
    return Number.parseInt(normalized, 10);
  }

  const match = /^(\d+(?:\.\d+)?)\s*(b|kb|mb|gb|tb|pb)$/.exec(normalized);
  if (!match) {
    throw new Error(`Invalid JSON body size limit: ${value}`);
  }

  const amount = Number.parseFloat(match[1]);
  const unit = match[2] as BodyLimitUnit;
  return Math.floor(amount * BODY_LIMIT_UNITS[unit]);
}

// Fastify rejects empty JSON bodies with FST_ERR_CTP_EMPTY_JSON_BODY,
// so restore the Express semantics while delegating non-empty bodies
// to Fastify's default parser to keep its prototype-poisoning protection.
function configureFastifyBodyParsers(adapter: FastifyAdapter): FastifyAdapter {
  const instance = adapter.getInstance();
  const { bodyLimit, onConstructorPoisoning, onProtoPoisoning } =
    instance.initialConfig;
  const parseJson = instance.getDefaultJsonParser(
    onProtoPoisoning ?? 'error',
    onConstructorPoisoning ?? 'error',
  );

  adapter.useBodyParser(
    'application/json',
    false,
    { bodyLimit },
    (req, body, done) => {
      if (body.length === 0) {
        done(null, {});
        return;
      }
      parseJson(req, body.toString(), done);
    },
  );

  // `useBodyParser` marks parsers as registered so that Nest's `app.init()`
  // does not stack its defaults on top (which throws
  // FST_ERR_CTP_ALREADY_PRESENT) — but that also skips Nest's urlencoded
  // parser, so replicate it here. `node:querystring` parses flat key/value
  // pairs like the `fast-querystring` library Nest uses.
  adapter.useBodyParser(
    'application/x-www-form-urlencoded',
    false,
    { bodyLimit },
    (_req, body, done) => {
      done(null, parseQuerystring(body.toString()));
    },
  );

  return adapter;
}

// x-safe-* headers carry attribution that Safe services trust, so a client must
// never be able to set one. Registered on the adapter, the hook runs before
// Nest middleware and on every route.
function configureSafeHeaderStripping(adapter: FastifyAdapter): void {
  adapter.getInstance().addHook('onRequest', (request, _reply, done) => {
    // request.headers can be a merged copy; middleware and handlers read raw
    for (const name of Object.keys(request.raw.headers)) {
      if (name.startsWith(SAFE_HEADER_PREFIX)) {
        delete request.raw.headers[name];
      }
    }
    done();
  });
}

/**
 * Applies the request handling shared by the app and its tests.
 */
export function configureFastifyAdapter(
  adapter: FastifyAdapter,
): FastifyAdapter {
  configureSafeHeaderStripping(adapter);
  return configureFastifyBodyParsers(adapter);
}

export function createFastifyAdapterFromConfiguration(
  config: FastifyAdapterConfiguration,
): FastifyAdapter {
  const bodyLimit = parseBodyLimit(config.bodyLimit);

  return configureFastifyAdapter(
    new FastifyAdapter({
      trustProxy: parseTrustProxy(config.trustProxy),
      routerOptions: FASTIFY_ROUTER_OPTIONS,
      ...(bodyLimit === undefined ? {} : { bodyLimit }),
    }),
  );
}

export function createFastifyAdapter(
  configurationService: Pick<IConfigurationService, 'get' | 'getOrThrow'>,
): FastifyAdapter {
  return createFastifyAdapterFromConfiguration({
    bodyLimit: configurationService.get<string>('httpServer.bodyLimit'),
    trustProxy: configurationService.getOrThrow<string>(
      'httpServer.trustProxy',
    ),
  });
}

export function configureShutdownHooks(app: INestApplication): void {
  const configurationService = app.get<IConfigurationService>(
    IConfigurationService,
  );
  // Skip shutdown hooks in development to allow fast restarts.
  // In dev mode, the OS reclaims connections when the process exits.
  if (!configurationService.getOrThrow('application.isDevelopment')) {
    app.enableShutdownHooks();
    limitShutdownTime(
      app.get<ILoggingService>(LoggingService),
      configurationService.getOrThrow(
        'application.shutdownTimeoutMilliseconds',
      ),
    );
  }
}

function configureSwagger(app: INestApplication): void {
  const configurationService = app.get<IConfigurationService>(
    IConfigurationService,
  );

  const config = new DocumentBuilder()
    .setTitle('Safe Client Gateway')
    .setVersion(configurationService.get('about.version') ?? '')
    .build();

  const options: SwaggerDocumentOptions = {
    operationIdFactory: (
      controllerKey: string,
      methodKey: string,
      version: string | undefined,
    ) => {
      const capitalize = (str: string): string =>
        str ? str[0].toUpperCase() + str.slice(1) : '';
      const decapitalize = (str: string): string =>
        str ? str[0].toLowerCase() + str.slice(1) : '';
      const versionPart = version ? capitalize(version) : '';
      const controllerPart = decapitalize(
        controllerKey
          .replace('Controller', '')
          .replace(new RegExp(versionPart, 'i'), ''),
      );
      const methodPart = capitalize(methodKey);
      return `${controllerPart}${methodPart}${versionPart}`;
    },
  };

  const document = SwaggerModule.createDocument(app, config, options);
  SwaggerModule.setup('api', app, document, {
    customfavIcon: '/favicon.png',
    customSiteTitle: 'Safe Client Gateway',
    customCss: `.topbar-wrapper img { content:url('logo.svg'); }`,
  });
}

async function configureCookies(app: INestApplication): Promise<void> {
  await (app as NestFastifyApplication).register(fastifyCookie);
}

export const DEFAULT_CONFIGURATION: Array<
  (app: INestApplication) => void | Promise<void>
> = [
  configureVersioning,
  configureShutdownHooks,
  configureSwagger,
  configureCookies,
];
