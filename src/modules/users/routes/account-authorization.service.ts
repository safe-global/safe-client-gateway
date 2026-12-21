// SPDX-License-Identifier: FSL-1.1-MIT
import { createHash, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { isHex, verifyMessage } from 'viem';
import { z } from 'zod';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { HttpExceptionNoLog } from '#/domain/common/errors/http-exception-no-log.error';
import type {
  AuthPayload,
  SiweAuthPayload,
} from '#/modules/auth/domain/entities/auth-payload.entity';
import { ACCESS_TOKEN_COOKIE_NAME } from '#/modules/auth/utils/auth-cookie.utils';
import type { AccountAuthorization } from '#/modules/users/domain/entities/account-authorization-challenge.entity';
import { AccountAuthorizationRequiredError } from '#/modules/users/domain/errors/account-authorization-required.error';
import { IUsersRepository } from '#/modules/users/domain/users.repository.interface';
import {
  type AccountAuthorizationChallengeResponse,
  AccountAuthorizationHeader,
  type AccountAuthorizationRequest,
} from '#/modules/users/routes/entities/account-authorization.entity';
import { ELEVATION_REQUIRED_ERROR } from '#/routes/common/auth/elevation.guard';
import type { HttpRequest } from '#/routes/common/http/http-request.utils';

type AuthorizationContext = Pick<HttpRequest, 'headers' | 'cookies'>;

const ChallengeIdSchema = z.uuidv4();

@Injectable()
export class AccountAuthorizationService {
  private readonly ttlSeconds: number;
  private readonly isMfaStepUpEnabled: boolean;
  private readonly elevationWindowSeconds: number;

  constructor(
    @Inject(IConfigurationService) configuration: IConfigurationService,
    @Inject(IUsersRepository)
    private readonly users: Pick<
      IUsersRepository,
      | 'deleteExpiredAccountAuthorizations'
      | 'storeAccountAuthorization'
      | 'getAccountAuthorizationExpiration'
    >,
  ) {
    this.ttlSeconds = configuration.getOrThrow<number>(
      'auth.accountAuthorizationTtlSeconds',
    );
    this.isMfaStepUpEnabled =
      configuration.getOrThrow<boolean>('features.mfaStepUp');
    this.elevationWindowSeconds = configuration.getOrThrow<number>(
      'auth.elevationWindowSeconds',
    );
  }

  async issue(
    request: AuthorizationContext,
    auth: AuthPayload,
    action: AccountAuthorizationRequest,
  ): Promise<AccountAuthorizationChallengeResponse> {
    if (!auth.isSiwe()) {
      throw new HttpExceptionNoLog(
        'siwe_session_required',
        HttpStatus.FORBIDDEN,
      );
    }

    const challengeId = randomUUID();
    const binding = this.getBinding(request, challengeId, action);
    const expiresAt = new Date(Date.now() + this.ttlSeconds * 1_000);
    await this.users.deleteExpiredAccountAuthorizations();
    await this.users.storeAccountAuthorization(binding, expiresAt);
    const expiration = expiresAt.toISOString();
    return {
      challengeId,
      message: this.message(request, auth, action, challengeId, expiration),
      expiresAt: expiration,
    };
  }

  /**
   * Throws unless the session freshly authorized `action`. The repository must
   * consume a returned SIWE binding in the write transaction.
   */
  async authorize(
    request: AuthorizationContext,
    auth: AuthPayload,
    action: AccountAuthorizationRequest,
  ): Promise<AccountAuthorization> {
    if (auth.isOidc()) {
      this.assertFreshMfa(auth);
      return { method: 'oidc' };
    }

    const id = ChallengeIdSchema.safeParse(
      request.headers[AccountAuthorizationHeader.Challenge.toLowerCase()],
    );
    const signature =
      request.headers[AccountAuthorizationHeader.Signature.toLowerCase()];
    if (
      !(auth.isSiwe() && id.success) ||
      typeof signature !== 'string' ||
      !isHex(signature)
    ) {
      throw new AccountAuthorizationRequiredError();
    }

    const binding = this.getBinding(request, id.data, action);
    const expiresAt =
      await this.users.getAccountAuthorizationExpiration(binding);
    if (!(expiresAt && expiresAt.getTime() > Date.now())) {
      throw new AccountAuthorizationRequiredError();
    }

    const valid = await verifyMessage({
      address: auth.signer_address,
      message: this.message(
        request,
        auth,
        action,
        id.data,
        expiresAt.toISOString(),
      ),
      signature,
    }).catch(() => false);
    if (!valid) {
      throw new AccountAuthorizationRequiredError();
    }
    return { method: 'siwe', binding };
  }

  // Same rollout switch as ElevationGuard, for clients without step-up yet.
  private assertFreshMfa(auth: AuthPayload): void {
    if (
      this.isMfaStepUpEnabled &&
      !auth.hasFreshMfa(this.elevationWindowSeconds)
    ) {
      throw new HttpExceptionNoLog(
        ELEVATION_REQUIRED_ERROR,
        HttpStatus.FORBIDDEN,
      );
    }
  }

  private getBinding(
    request: AuthorizationContext,
    challengeId: string,
    action: AccountAuthorizationRequest,
  ): string {
    const accessToken = request.cookies?.[ACCESS_TOKEN_COOKIE_NAME];
    const origin = request.headers.origin;
    if (!accessToken || typeof origin !== 'string') {
      throw new AccountAuthorizationRequiredError();
    }
    return createHash('sha256')
      .update(
        JSON.stringify([
          accessToken,
          origin,
          challengeId,
          action.action,
          'walletAddress' in action ? action.walletAddress.toLowerCase() : null,
        ]),
      )
      .digest('hex');
  }

  private message(
    request: AuthorizationContext,
    auth: SiweAuthPayload,
    action: AccountAuthorizationRequest,
    challengeId: string,
    expiresAt: string,
  ): string {
    return [
      'Safe account authorization',
      `Origin: ${request.headers.origin}`,
      `Account: ${auth.sub}`,
      `Signer: ${auth.signer_address}`,
      `Action: ${action.action}`,
      ...('walletAddress' in action
        ? [`Wallet: ${action.walletAddress.toLowerCase()}`]
        : []),
      `Challenge: ${challengeId}`,
      `Expires: ${expiresAt}`,
    ].join('\n');
  }
}
