// SPDX-License-Identifier: FSL-1.1-MIT
import { derToJose } from 'ecdsa-sig-formatter';
import { JWT_ES_ALGORITHM } from '#/datasources/jwt/jwt.constants';

function encodeSegment(segment: object): string {
  return Buffer.from(JSON.stringify(segment)).toString('base64url');
}

/** Given the JWS signing input, returns its DER-encoded ECDSA signature. */
export type DerSigner = (signingInput: Buffer) => Promise<Buffer>;

/**
 * Assembles an ES256 compact JWS whose signing is delegated to `sign`, for a
 * private key that never leaves its holder (AWS KMS).
 *
 * @param args.payload - The claims, with second-based NumericDates.
 * @param args.sign - Given the JWS signing input
 *   (`base64url(header).base64url(payload)`), returns the DER-encoded ECDSA
 *   signature, the format KMS `Sign` returns.
 * @returns The signed compact JWS (`header.payload.signature`).
 */
export async function signJws(args: {
  payload: object;
  sign: DerSigner;
}): Promise<string> {
  const header = { alg: JWT_ES_ALGORITHM, typ: 'JWT' };
  const signingInput = `${encodeSegment(header)}.${encodeSegment(args.payload)}`;
  const der = await args.sign(Buffer.from(signingInput));
  // KMS returns a DER ECDSA signature; JWS/ES256 needs raw R||S (base64url).
  const signature = derToJose(der, JWT_ES_ALGORITHM);
  return `${signingInput}.${signature}`;
}
