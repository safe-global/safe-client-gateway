// SPDX-License-Identifier: FSL-1.1-MIT

import { createHash } from 'node:crypto';
import {
  createPkcePair,
  PKCE_CODE_VERIFIER_LENGTH,
} from '#/modules/auth/utils/pkce.utils';

describe('pkce.utils', () => {
  describe('createPkcePair', () => {
    it('generates a base64url code verifier of the expected length', () => {
      const { codeVerifier } = createPkcePair();

      expect(codeVerifier).toMatch(
        new RegExp(`^[A-Za-z0-9_-]{${PKCE_CODE_VERIFIER_LENGTH}}$`),
      );
    });

    it('derives the S256 code challenge from the verifier', () => {
      const { codeVerifier, codeChallenge } = createPkcePair();

      expect(codeChallenge).toBe(
        createHash('sha256').update(codeVerifier).digest('base64url'),
      );
    });

    it('generates a new pair on each call', () => {
      const first = createPkcePair();
      const second = createPkcePair();

      expect(first.codeVerifier).not.toBe(second.codeVerifier);
      expect(first.codeChallenge).not.toBe(second.codeChallenge);
    });
  });
});
