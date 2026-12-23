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

export const RedirectUrlSchema = z
  .string()
  .max(2048, 'Redirect URL exceeds max length')
  .refine((val) => !hasControlChars(val), {
    message: 'Redirect URL contains invalid characters',
  })
  .optional();

/** A required {@link RedirectUrlSchema} that is an absolute URL. */
export const AbsoluteRedirectUrlSchema = RedirectUrlSchema.unwrap().pipe(
  z.url(),
);
