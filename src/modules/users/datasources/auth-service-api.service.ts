// SPDX-License-Identifier: FSL-1.1-MIT
import { sign as cryptoSign, randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { type DerSigner, signJws } from '#/datasources/jwt/jws-signer.utils';
import { AwsKmsSignerService } from '#/datasources/kms/aws-kms-signer.service';
import {
  NetworkRequestError,
  NetworkResponseError,
} from '#/datasources/network/entities/network.error.entity';
import {
  type INetworkService,
  NetworkService,
} from '#/datasources/network/network.service.interface';
import { toSecondsTimestamp } from '#/domain/common/utils/time';
import { DataSourceError } from '#/domain/errors/data-source.error';
import {
  type ILoggingService,
  LoggingService,
} from '#/logging/logging.interface';
import type {
  ProvisionedUser,
  ProvisionIdentity,
} from '#/modules/users/domain/entities/provisioned-user.entity';
import { SigningKeyNotConfiguredError } from '#/modules/users/domain/errors/signing-key-not-configured.error';
import { type Raw, rawify } from '#/validation/entities/raw.entity';

/**
 * Client of safe-auth-service's internal API, authenticated with a
 * short-lived token signed by CGW's KMS key.
 *
 * Every failure is a 503: a rejection here is CGW's fault, never the end
 * user's, and the upstream answer may name the identity that was sent.
 */
@Injectable()
export class AuthServiceApi {
  private static readonly PROVISION_TOKEN_ISSUER = 'safe-client-gateway';
  private static readonly PROVISION_TOKEN_AUDIENCE =
    'safe-auth-service:provision';
  private static readonly PROVISION_TOKEN_LIFETIME_SECONDS = 300;
  /**
   * A token this close to its expiry is replaced, so one in flight outlives
   * the request timeout and a clock that differs between the two services.
   */
  private static readonly PROVISION_TOKEN_REFRESH_MARGIN_SECONDS = 60;
  private static readonly PROVISION_TOKEN_REUSE_MS =
    (AuthServiceApi.PROVISION_TOKEN_LIFETIME_SECONDS -
      AuthServiceApi.PROVISION_TOKEN_REFRESH_MARGIN_SECONDS) *
    1_000;

  private readonly baseUri: string;
  // Unset with no signing key: the app still boots, provisioning fails on use.
  private readonly sign: DerSigner | undefined;
  private cachedToken: { token: Promise<string>; refreshAtMs: number } | null =
    null;

  constructor(
    @Inject(IConfigurationService)
    configurationService: IConfigurationService,
    @Inject(NetworkService)
    private readonly networkService: INetworkService,
    @Inject(LoggingService)
    private readonly loggingService: ILoggingService,
  ) {
    this.baseUri = configurationService.getOrThrow<string>(
      'authService.baseUri',
    );
    this.sign = AuthServiceApi.createSign(configurationService);
  }

  /**
   * Gets the safe-auth-service account of {@link identity}, which is created
   * the first time the identity is seen. The same identity always gives the
   * same account.
   *
   * Not cached: it is a write the first time, and has no reader that repeats.
   */
  async provisionUser(
    identity: ProvisionIdentity,
  ): Promise<Raw<ProvisionedUser>> {
    try {
      const token = await this.getToken();
      const { data } = await this.networkService.post<ProvisionedUser>({
        url: `${this.baseUri}/api/v1/internal/users/provision`,
        data: identity,
        networkRequest: {
          headers: { Authorization: `Bearer ${token}` },
        },
      });
      return rawify(data);
    } catch (error) {
      this.loggingService.error(AuthServiceApi.describeFailure(error));
      // Always a 503: the upstream status and body are never forwarded.
      throw new DataSourceError(
        'Service unavailable',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  /** What failed, without the identity, the upstream body or the key ARN. */
  private static describeFailure(error: unknown): string {
    if (error instanceof NetworkResponseError) {
      return `safe-auth-service refused the provision request: ${error.response.status}`;
    }
    if (error instanceof NetworkRequestError) {
      return 'safe-auth-service did not answer the provision request';
    }
    return `Failed to sign the safe-auth-service provision token: ${error instanceof Error ? error.name : 'unknown error'}`;
  }

  /**
   * The token to send, signed once and reused until it is close to its
   * expiry. Concurrent callers share one signing, and a failed one is not
   * kept.
   */
  private getToken(): Promise<string> {
    const nowMs = Date.now();
    if (!this.cachedToken || nowMs >= this.cachedToken.refreshAtMs) {
      const token = this.signToken(nowMs).catch((error: unknown) => {
        if (this.cachedToken?.token === token) {
          this.cachedToken = null;
        }
        throw error;
      });
      this.cachedToken = {
        token,
        refreshAtMs: nowMs + AuthServiceApi.PROVISION_TOKEN_REUSE_MS,
      };
    }
    return this.cachedToken.token;
  }

  private async signToken(nowMs: number): Promise<string> {
    if (!this.sign) {
      throw new SigningKeyNotConfiguredError();
    }
    const issuedAt = toSecondsTimestamp(new Date(nowMs));
    return await signJws({
      payload: {
        iss: AuthServiceApi.PROVISION_TOKEN_ISSUER,
        aud: AuthServiceApi.PROVISION_TOKEN_AUDIENCE,
        iat: issuedAt,
        exp: issuedAt + AuthServiceApi.PROVISION_TOKEN_LIFETIME_SECONDS,
        jti: randomUUID(),
      },
      sign: this.sign,
    });
  }

  /**
   * Signs with the KMS key, or, in local development where there is none,
   * with a private key from the environment.
   */
  private static createSign(
    configurationService: IConfigurationService,
  ): DerSigner | undefined {
    const keyId = configurationService.get<string>(
      'authService.provision.kms.keyId',
    );
    if (keyId) {
      const signer = new AwsKmsSignerService({
        keyId,
        webIdentityTokenFile: configurationService.get<string>(
          'authService.provision.kms.webIdentityTokenFile',
        ),
        timeouts: {
          connectionMs: configurationService.getOrThrow<number>(
            'authService.provision.kms.connectionTimeoutMs',
          ),
          requestMs: configurationService.getOrThrow<number>(
            'authService.provision.kms.requestTimeoutMs',
          ),
        },
      });
      return (signingInput) => signer.sign(signingInput);
    }
    const privateKey = configurationService.get<string>(
      'authService.provision.privateKey',
    );
    if (privateKey) {
      // DER, as KMS answers, so both keys go through the same assembly.
      return (signingInput) =>
        Promise.resolve(
          cryptoSign('sha256', signingInput, {
            key: privateKey,
            dsaEncoding: 'der',
          }),
        );
    }
    return undefined;
  }
}
