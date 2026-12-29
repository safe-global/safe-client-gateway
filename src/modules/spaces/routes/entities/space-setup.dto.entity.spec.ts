// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import { createSpaceSetupDtoBuilder } from '#/modules/spaces/routes/entities/__tests__/create-space-setup.dto.builder';
import {
  CreateSpaceSetupSchema,
  SPACE_ID_RETURN_URL_PLACEHOLDER,
} from '#/modules/spaces/routes/entities/space-setup.dto.entity';

describe('CreateSpaceSetupSchema', () => {
  describe('returnUrl', () => {
    it('keeps an absolute URL and its placeholders unchanged', () => {
      const returnUrl = `${faker.internet.url({ appendSlash: false })}/welcome/survey?spaceId=${SPACE_ID_RETURN_URL_PLACEHOLDER}&sessionId={CHECKOUT_SESSION_ID}`;
      const body = createSpaceSetupDtoBuilder()
        .with('returnUrl', returnUrl)
        .build();

      expect(CreateSpaceSetupSchema.parse(body).returnUrl).toBe(returnUrl);
    });

    it.each([
      { reason: 'missing', returnUrl: undefined },
      { reason: 'empty', returnUrl: '' },
      { reason: 'a relative path', returnUrl: `/${faker.word.noun()}` },
      {
        reason: 'over 2048 characters',
        returnUrl: `${faker.internet.url()}?q=${faker.string.alpha(2048)}`,
      },
      {
        reason: 'a URL with a control character',
        returnUrl: `${faker.internet.url()}\n`,
      },
    ])('is rejected when it is $reason', ({ returnUrl }) => {
      const body = { ...createSpaceSetupDtoBuilder().build(), returnUrl };

      const result = CreateSpaceSetupSchema.safeParse(body);

      expect(result.error?.issues).toEqual([
        expect.objectContaining({ path: ['returnUrl'] }),
      ]);
    });
  });
});
