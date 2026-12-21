// SPDX-License-Identifier: FSL-1.1-MIT
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { Hex } from 'viem';
import { verifyMessage } from 'viem';
import {
  generateSiweNonce,
  parseSiweMessage,
  type SiweMessage,
} from 'viem/siwe';
import { IConfigurationService } from '#/config/configuration.service.interface';
import { ISiweApi } from '#/domain/interfaces/siwe-api.interface';
import { buildSiweMessageSchema } from '#/modules/siwe/domain/entities/siwe-message.entity';
import type { ISiweRepository } from '#/modules/siwe/domain/siwe.repository.interface';

@Injectable()
export class SiweRepository implements ISiweRepository {
  private readonly siweMessageSchema: ReturnType<typeof buildSiweMessageSchema>;

  constructor(
    @Inject(ISiweApi)
    private readonly siweApi: ISiweApi,
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
  ) {
    const clockSkewSeconds = this.configurationService.getOrThrow<number>(
      'auth.clockSkewSeconds',
    );
    const allowedDomains = this.configurationService.getOrThrow<Array<string>>(
      'auth.allowedSiweDomains',
    );
    this.siweMessageSchema = buildSiweMessageSchema({
      clockSkewSeconds,
      allowedDomains,
    });
  }

  /**
   * Generates a unique nonce and stores it in cache for later verification.
   *
   * @returns nonce - unique string to be signed
   */
  async generateNonce(): Promise<{ nonce: string }> {
    const nonce = generateSiweNonce();

    await this.siweApi.storeNonce(nonce);

    return {
      nonce,
    };
  }

  async getValidatedSiweMessage(args: {
    message: string;
    signature: Hex;
  }): Promise<SiweMessage> {
    // Consumed before any validation, so a rejected attempt also uses it up
    const { nonce } = parseSiweMessage(args.message);
    const isNonceConsumed = !!nonce && (await this.siweApi.consumeNonce(nonce));

    const result = this.siweMessageSchema.safeParse(args.message);
    if (!result.success) {
      throw new UnauthorizedException('Invalid message');
    }

    if (!isNonceConsumed) {
      throw new UnauthorizedException('Invalid nonce');
    }

    const isValidSignature = await verifyMessage({
      message: args.message,
      signature: args.signature,
      address: result.data.address,
    }).catch(() => false);

    if (!isValidSignature) {
      throw new UnauthorizedException('Invalid signature');
    }

    return result.data;
  }
}
