// SPDX-License-Identifier: FSL-1.1-MIT
import { z } from 'zod';

function hasControlChars(str: string): boolean {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export const REDIRECT_URL_MAX_LENGTH = 2048;
export const REDIRECT_URL_TOO_LONG_MESSAGE = 'Redirect URL exceeds max length';

export const RedirectUrlSchema = z
  .string()
  .max(REDIRECT_URL_MAX_LENGTH, REDIRECT_URL_TOO_LONG_MESSAGE)
  .refine((val) => !hasControlChars(val), {
    message: 'Redirect URL contains invalid characters',
  })
  .optional();

/** A required {@link RedirectUrlSchema} that is an absolute URL. */
export const AbsoluteRedirectUrlSchema = RedirectUrlSchema.unwrap().pipe(
  z.url(),
);
