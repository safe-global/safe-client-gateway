// SPDX-License-Identifier: FSL-1.1-MIT
import { sign as cryptoSign, generateKeyPairSync } from 'node:crypto';
import { faker } from '@faker-js/faker';
import { signJws } from '#/datasources/jwt/jws-signer.utils';
import { JWT_ES_ALGORITHM } from '#/datasources/jwt/jwt.constants';
import { jwtClientFactory } from '#/datasources/jwt/jwt.module';

describe('signJws', () => {
  function createKeyPair(): { privateKey: string; publicKey: string } {
    return generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
  }

  // Mimics AWS KMS Sign (RAW + ECDSA_SHA_256): a DER-encoded signature.
  function derSigner(privateKey: string) {
    return (input: Buffer): Promise<Buffer> =>
      Promise.resolve(
        cryptoSign('sha256', input, { key: privateKey, dsaEncoding: 'der' }),
      );
  }

  it('builds an ES256 token that verifies against the public key', async () => {
    const { privateKey, publicKey } = createKeyPair();
    const issuer = faker.internet.domainName();
    const payload = { iss: issuer, [faker.string.alpha(8)]: faker.word.noun() };

    const token = await signJws({ payload, sign: derSigner(privateKey) });

    expect(
      jwtClientFactory().verify(token, {
        issuer,
        secretOrPrivateKey: publicKey,
        algorithms: [JWT_ES_ALGORITHM],
      }),
    ).toStrictEqual(payload);
  });

  it('signs base64url(header).base64url(payload) and writes the signature as raw R||S', async () => {
    const { privateKey } = createKeyPair();
    const payload = { iss: faker.internet.domainName() };
    const sign = vi.fn(derSigner(privateKey));

    const token = await signJws({ payload, sign });

    const [header, body, signature] = token.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({
      alg: 'ES256',
      typ: 'JWT',
    });
    expect(JSON.parse(Buffer.from(body, 'base64url').toString())).toEqual(
      payload,
    );
    expect(sign).toHaveBeenCalledExactlyOnceWith(
      Buffer.from(`${header}.${body}`),
    );
    expect(Buffer.from(signature, 'base64url')).toHaveLength(64);
  });

  it('forwards a signing failure', async () => {
    const failure = new Error(faker.lorem.sentence());

    await expect(
      signJws({
        payload: { iss: faker.internet.domainName() },
        sign: () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure);
  });
});
