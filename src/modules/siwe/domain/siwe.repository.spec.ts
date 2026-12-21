// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { UnauthorizedException } from '@nestjs/common';
import type { Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createSiweMessage, type SiweMessage } from 'viem/siwe';
import { FakeConfigurationService } from '#/config/__tests__/fake.configuration.service';
import { FakeCacheService } from '#/datasources/cache/__tests__/fake.cache.service';
import { CacheRouter } from '#/datasources/cache/cache.router';
import { SiweApi } from '#/modules/siwe/datasources/siwe-api.service';
import { siweMessageBuilder } from '#/modules/siwe/domain/entities/__tests__/siwe-message.builder';
import { SiweRepository } from '#/modules/siwe/domain/siwe.repository';

describe('SiweRepository', () => {
  let target: SiweRepository;
  let fakeCacheService: FakeCacheService;
  let allowedDomain: string;
  let clockSkewSeconds: number;
  const signer = privateKeyToAccount(generatePrivateKey());

  beforeEach(() => {
    allowedDomain = faker.internet.domainName();
    clockSkewSeconds = faker.number.int({ min: 1, max: 30 });
    const fakeConfigurationService = new FakeConfigurationService();
    fakeConfigurationService.set('auth.nonceTtlSeconds', faker.number.int());
    fakeConfigurationService.set('auth.clockSkewSeconds', clockSkewSeconds);
    fakeConfigurationService.set('auth.allowedSiweDomains', [allowedDomain]);
    fakeCacheService = new FakeCacheService();
    target = new SiweRepository(
      new SiweApi(fakeConfigurationService, fakeCacheService),
      fakeConfigurationService,
    );
  });

  function buildMessage(nonce: string): SiweMessage {
    return siweMessageBuilder()
      .with('domain', allowedDomain)
      .with('uri', `https://${allowedDomain}`)
      .with('address', signer.address)
      .with('nonce', nonce)
      .build();
  }

  async function sign(
    siweMessage: SiweMessage,
  ): Promise<{ message: string; signature: Hex }> {
    const message = createSiweMessage(siweMessage);
    return { message, signature: await signer.signMessage({ message }) };
  }

  describe('getValidatedSiweMessage', () => {
    it('should return the message and consume its nonce', async () => {
      const { nonce } = await target.generateNonce();
      const args = await sign(buildMessage(nonce));

      await expect(target.getValidatedSiweMessage(args)).resolves.toEqual(
        expect.objectContaining({ address: signer.address, nonce }),
      );

      await expect(
        fakeCacheService.hGet(CacheRouter.getAuthNonceCacheDir(nonce)),
      ).resolves.toBeNull();
    });

    it('should not accept a nonce a second time', async () => {
      const { nonce } = await target.generateNonce();
      const args = await sign(buildMessage(nonce));
      await target.getValidatedSiweMessage(args);

      await expect(target.getValidatedSiweMessage(args)).rejects.toThrow(
        new UnauthorizedException('Invalid nonce'),
      );
    });

    it('should consume the nonce if the signature is invalid', async () => {
      const { nonce } = await target.generateNonce();
      const { message } = await sign(buildMessage(nonce));
      const otherSigner = privateKeyToAccount(generatePrivateKey());
      const signature = await otherSigner.signMessage({ message });

      await expect(
        target.getValidatedSiweMessage({ message, signature }),
      ).rejects.toThrow(new UnauthorizedException('Invalid signature'));

      await expect(
        fakeCacheService.hGet(CacheRouter.getAuthNonceCacheDir(nonce)),
      ).resolves.toBeNull();
    });

    it.each<[string, (message: SiweMessage) => SiweMessage]>([
      [
        'its domain is not allowed',
        (message): SiweMessage => ({
          ...message,
          domain: faker.internet.domainName(),
        }),
      ],
      [
        'its URI is not allowed',
        (message): SiweMessage => ({
          ...message,
          uri: faker.internet.url({ appendSlash: false }),
        }),
      ],
      [
        'it has expired',
        (message): SiweMessage => ({
          ...message,
          expirationTime: new Date(
            Date.now() - (clockSkewSeconds + 60) * 1_000,
          ),
        }),
      ],
      [
        'it is not yet valid',
        (message): SiweMessage => ({
          ...message,
          notBefore: new Date(Date.now() + (clockSkewSeconds + 60) * 1_000),
        }),
      ],
    ])(
      'should consume the nonce if the message is rejected because %s',
      async (_, invalidate) => {
        const { nonce } = await target.generateNonce();
        const invalidArgs = await sign(invalidate(buildMessage(nonce)));

        await expect(
          target.getValidatedSiweMessage(invalidArgs),
        ).rejects.toThrow(new UnauthorizedException('Invalid message'));

        await expect(
          fakeCacheService.hGet(CacheRouter.getAuthNonceCacheDir(nonce)),
        ).resolves.toBeNull();
        // A valid message cannot reuse the nonce of the rejected one
        await expect(
          target.getValidatedSiweMessage(await sign(buildMessage(nonce))),
        ).rejects.toThrow(new UnauthorizedException('Invalid nonce'));
      },
    );

    it('should reject a message from which no nonce can be read', async () => {
      const { nonce } = await target.generateNonce();
      const message = faker.lorem.paragraph();
      const signature = await signer.signMessage({ message });

      await expect(
        target.getValidatedSiweMessage({ message, signature }),
      ).rejects.toThrow(new UnauthorizedException('Invalid message'));

      await expect(
        fakeCacheService.hGet(CacheRouter.getAuthNonceCacheDir(nonce)),
      ).resolves.toBe(nonce);
    });

    it('should reject an unknown nonce', async () => {
      const args = await sign(
        buildMessage(faker.string.alphanumeric({ length: 17 })),
      );

      await expect(target.getValidatedSiweMessage(args)).rejects.toThrow(
        new UnauthorizedException('Invalid nonce'),
      );

      expect(fakeCacheService.keyCount()).toBe(0);
    });

    it('should reject a message the schema rejects as invalid, even with an unknown nonce', async () => {
      const args = await sign({
        ...buildMessage(faker.string.alphanumeric({ length: 17 })),
        domain: faker.internet.domainName(),
      });

      await expect(target.getValidatedSiweMessage(args)).rejects.toThrow(
        new UnauthorizedException('Invalid message'),
      );

      expect(fakeCacheService.keyCount()).toBe(0);
    });

    it('should reject an expired nonce', async () => {
      const { nonce } = await target.generateNonce();
      const args = await sign(buildMessage(nonce));
      // Mimic TTL expiration
      fakeCacheService.clear();

      await expect(target.getValidatedSiweMessage(args)).rejects.toThrow(
        new UnauthorizedException('Invalid nonce'),
      );
    });

    it('should validate only one of concurrent verifications of a nonce', async () => {
      const { nonce } = await target.generateNonce();
      const args = await sign(buildMessage(nonce));

      const results = await Promise.allSettled(
        Array.from({ length: faker.number.int({ min: 2, max: 5 }) }, () =>
          target.getValidatedSiweMessage(args),
        ),
      );

      expect(
        results.filter(({ status }) => status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.filter(({ status }) => status === 'rejected'),
      ).toStrictEqual(
        Array.from({ length: results.length - 1 }, () => ({
          status: 'rejected',
          reason: new UnauthorizedException('Invalid nonce'),
        })),
      );
    });
  });
});
