// SPDX-License-Identifier: FSL-1.1-MIT

import { timingSafeEqual } from 'node:crypto';
import {
  Controller,
  Get,
  Inject,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  ApiForbiddenResponse,
  ApiFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { ILoggingService, LoggingService } from '#/logging/logging.interface';
import { asError } from '#/logging/utils';
import type { AuthPayload } from '#/modules/auth/domain/entities/auth-payload.entity';
import type { OidcState } from '#/modules/auth/domain/entities/oidc-state.entity';
import { Authenticator } from '#/modules/auth/oidc/routes/entities/authenticator.entity';
import {
  type OidcConnection,
  OidcConnectionSchema,
} from '#/modules/auth/oidc/routes/entities/oidc-connection.entity';
import {
  type OidcStateCookie,
  parseOidcStateCookie,
  serializeOidcStateCookie,
} from '#/modules/auth/oidc/routes/entities/oidc-state-cookie.entity';
import { OidcAuthRateLimitGuard } from '#/modules/auth/oidc/routes/guards/oidc-auth-rate-limit.guard';
import { OidcAuthService } from '#/modules/auth/oidc/routes/oidc-auth.service';
import { AuthGuard } from '#/modules/auth/routes/guards/auth.guard';
import {
  ACCESS_TOKEN_COOKIE_NAME,
  getClearCookieOptions,
  getSetCookieOptions,
} from '#/modules/auth/utils/auth-cookie.utils';
import { Auth } from '#/routes/common/auth/auth.decorator';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';
import { RedirectUrlSchema } from '#/validation/entities/schemas/redirect-url.schema';
import { ValidationPipe } from '#/validation/pipes/validation.pipe';

/**
 * The OidcAuthController handles OIDC (Auth0) authentication: the
 * Authorization Code Flow with PKCE, ending in the `access_token` cookie.
 * See `src/modules/auth/AUTH.md` for the full flow, the state cookie and the
 * callback error handling.
 *
 * Note: OIDC authentication is gated by the `FF_OIDC_AUTH` feature flag.
 */
@ApiTags('auth')
@UseGuards(OidcAuthRateLimitGuard)
@Controller({ path: 'auth', version: '1' })
export class OidcAuthController {
  // `__Host-`: browsers only accept it Secure, on Path=/ and without Domain.
  static readonly OIDC_STATE_COOKIE_NAME = '__Host-auth_state';
  private readonly isProduction: boolean;

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    private readonly oidcAuthService: OidcAuthService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.isProduction = this.configurationService.getOrThrow<boolean>(
      'application.isProduction',
    );
  }

  @ApiOperation({
    summary: 'Start OIDC authorization code flow',
    description:
      'Redirects the browser to OIDC provider login page with a generated state value and PKCE code verifier stored in an HTTP-only cookie.',
  })
  @ApiQuery({
    name: 'redirect_url',
    required: false,
    type: String,
    description:
      'URL to redirect to after successful login. Must be same-origin as the configured post-login redirect URI.',
    example: '/settings',
  })
  @ApiQuery({
    name: 'connection',
    required: false,
    type: String,
    description:
      'OIDC connection name to route to a specific identity provider.',
  })
  @ApiQuery({
    name: 'enroll',
    required: false,
    type: Boolean,
    description:
      'When true, requests hosted enrollment of a new authenticator: the provider challenges an existing factor, then walks the user through enrolling the new one.',
  })
  @ApiQuery({
    name: 'elevate',
    required: false,
    type: Boolean,
    description:
      'When true, requests step-up authentication: the provider re-challenges a second factor and the resulting session is elevated for sensitive actions.',
  })
  @ApiFoundResponse({
    description: 'Redirect to OIDC authorize endpoint',
  })
  @Get('oidc/authorize')
  authorize(
    @Res({ passthrough: true })
    res: FastifyReply,
    @Query('redirect_url', new ValidationPipe(RedirectUrlSchema))
    redirectUrl?: string,
    @Query('connection', new ValidationPipe(OidcConnectionSchema.optional()))
    connection?: OidcConnection,
    @Query('enroll', new ValidationPipe(z.literal('true').optional()))
    enroll?: 'true',
    @Query('elevate', new ValidationPipe(z.literal('true').optional()))
    elevate?: 'true',
  ): void {
    const { authorizationUrl, state, codeVerifier, stateMaxAge } =
      this.oidcAuthService.createOidcAuthorizationRequest(redirectUrl, {
        connection,
        enroll: enroll === 'true',
        elevate: elevate === 'true',
      });

    res.setCookie(
      OidcAuthController.OIDC_STATE_COOKIE_NAME,
      serializeOidcStateCookie({ state, codeVerifier }),
      // `stateMaxAge` is in milliseconds; cookies expect seconds. Floor to at
      // least 1s so a sub-second TTL never collapses to `Max-Age=0`, which a
      // browser drops immediately and would break the callback state check.
      getSetCookieOptions(
        this.isProduction,
        Math.max(1, Math.floor(stateMaxAge / 1_000)),
      ),
    );
    res.redirect(authorizationUrl, 302);
  }

  @ApiOperation({
    summary: 'Handle OIDC authorization callback',
    description:
      'Exchanges the OIDC authorization code (with the PKCE code verifier from the state cookie) for user information, mints the internal JWT cookie, and redirects to the provided post-login URL or a configured default one.',
  })
  @ApiQuery({
    name: 'code',
    required: false,
    type: String,
    description: 'Authorization code returned by the OIDC provider',
    example: 'SplxlOBeZQQYbYS6WxSbIA',
  })
  @ApiQuery({
    name: 'state',
    required: false,
    type: String,
    description: 'State parameter returned by the OIDC provider',
    example: 'af0ifjsldkj',
  })
  @ApiQuery({
    name: 'error',
    required: false,
    type: String,
    description: 'Error parameter returned by the OIDC provider',
    example: 'access_denied',
  })
  @ApiQuery({
    name: 'error_description',
    required: false,
    type: String,
    description:
      'Description of the error returned by the OIDC provider (if failed)',
    example: 'The user has denied the request',
  })
  @ApiFoundResponse({
    description:
      'Redirect to the post-login URL. On error, includes error query parameter.',
  })
  @Get('oidc/callback')
  async callback(
    @Req() req: HttpRequest,
    @Res({ passthrough: true })
    res: FastifyReply,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
    @Query('error_description') errorDescription?: string,
  ): Promise<void> {
    const stateCookie = parseOidcStateCookie(
      req.cookies?.[OidcAuthController.OIDC_STATE_COOKIE_NAME],
    );
    // Always clear the one-time state cookie
    res.setCookie(
      OidcAuthController.OIDC_STATE_COOKIE_NAME,
      '',
      getClearCookieOptions(this.isProduction),
    );
    const cookieState = this.oidcAuthService.verifyState(stateCookie?.state);

    if (error) {
      this.loggingService.warn(
        `Auth callback: provider error: ${error}${errorDescription ? ` - ${errorDescription}` : ''}`,
      );
      res.redirect(
        this.buildErrorRedirectUrl(error, cookieState, errorDescription),
        302,
      );
      return;
    }

    if (!(code && state)) {
      this.loggingService.warn('Auth callback: missing code or state');
      res.redirect(
        this.buildErrorRedirectUrl('invalid_request', cookieState),
        302,
      );
      return;
    }

    if (!(stateCookie && cookieState && this.isSameState(stateCookie, state))) {
      this.loggingService.warn(
        `Auth callback: ${this.describeStateRejection(stateCookie, cookieState)}`,
      );
      res.redirect(this.buildErrorRedirectUrl('invalid_request'), 302);
      return;
    }

    try {
      const { accessToken, maxAge, userId } =
        await this.oidcAuthService.authenticateWithOidc(
          code,
          stateCookie.codeVerifier,
          cookieState.elevate === true,
          req.cookies?.[ACCESS_TOKEN_COOKIE_NAME],
        );

      if (cookieState.enroll === true) {
        try {
          await this.oidcAuthService.cleanupSupersededAuthenticators(userId);
        } catch (cleanupError) {
          this.loggingService.warn(
            `Auth callback: superseded authenticator cleanup failed: ${asError(cleanupError).message}`,
          );
        }
      }

      res.setCookie(
        ACCESS_TOKEN_COOKIE_NAME,
        accessToken,
        getSetCookieOptions(this.isProduction, maxAge),
      );
      res.redirect(
        this.oidcAuthService.getPostLoginRedirectUri(cookieState),
        302,
      );
    } catch (err) {
      const error = asError(err);
      this.loggingService.warn(
        `Auth callback: authentication failed: ${error.message}`,
      );
      res.redirect(
        this.buildErrorRedirectUrl('authentication_failed', cookieState),
        302,
      );
    }
  }

  @ApiOperation({
    summary: 'List MFA authenticators',
    description:
      'Lists the MFA authentication methods of the authenticated user for the self-service authenticator ' +
      'management UI.',
  })
  @ApiOkResponse({
    description: 'MFA authentication methods',
    type: Authenticator,
    isArray: true,
  })
  @ApiForbiddenResponse({ description: 'Not authenticated' })
  @UseGuards(AuthGuard)
  @Get('oidc/mfa/authenticators')
  async listAuthenticators(
    @Auth() authPayload: AuthPayload,
  ): Promise<Array<Authenticator>> {
    return await this.oidcAuthService.listAuthenticators(authPayload);
  }

  private isSameState(stateCookie: OidcStateCookie, state: string): boolean {
    const expected = Buffer.from(stateCookie.state);
    const actual = Buffer.from(state);
    return (
      expected.length === actual.length && timingSafeEqual(expected, actual)
    );
  }

  private describeStateRejection(
    stateCookie: OidcStateCookie | undefined,
    cookieState: OidcState | undefined,
  ): string {
    if (!stateCookie) {
      return 'missing or malformed state cookie';
    }
    if (!cookieState) {
      return 'invalid or expired state';
    }
    return 'state mismatch';
  }

  /**
   * Builds a redirect URL with the given error message as a query parameter.
   * @param error error message to include in the redirect URL
   * @param state optional verified OIDC state whose redirect URL, if still
   * allowed, is used. Otherwise the configured default post-login redirect
   * URI is used.
   * @param errorDescription optional description of the error
   * @returns fully qualified URL to redirect the user to
   */
  private buildErrorRedirectUrl(
    error: string,
    state?: OidcState,
    errorDescription?: string,
  ): string {
    const url = new URL(this.oidcAuthService.getPostLoginRedirectUri(state));
    url.searchParams.set('error', error);
    if (errorDescription) {
      url.searchParams.set('error_description', errorDescription);
    }
    return url.toString();
  }
}
