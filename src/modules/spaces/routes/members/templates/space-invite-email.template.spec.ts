// SPDX-License-Identifier: FSL-1.1-MIT
import { faker } from '@faker-js/faker';
import {
  renderSpaceInviteEmailHtml,
  renderSpaceInviteEmailText,
} from '#/modules/spaces/routes/members/templates/space-invite-email.template';
import { fakeEmailAddress } from '#/validation/entities/schemas/__tests__/email-address.builder';

const HAIR_SPACE = ' ';

describe('space invite email template', () => {
  const render = [
    ['HTML', renderSpaceInviteEmailHtml],
    ['text', renderSpaceInviteEmailText],
  ] as const;

  it.each(render)(
    'should break up a domain-like workspace name in the %s body',
    (_label, renderEmail) => {
      const domain = faker.internet.domainName();
      const [label, tld] = domain.split(/\.(?=[^.]+$)/);

      const body = renderEmail({
        email: fakeEmailAddress(),
        workspaceName: domain,
        actionUrl: faker.internet.url(),
      });

      expect(body).not.toContain(domain);
      expect(body).toContain(`${label}.${HAIR_SPACE}${tld}`);
    },
  );

  it.each(render)(
    'should keep a workspace name without dots as typed in the %s body',
    (_label, renderEmail) => {
      const workspaceName = faker.company.name().replaceAll(/[^\w ]/g, '');

      const body = renderEmail({
        email: fakeEmailAddress(),
        workspaceName,
        actionUrl: faker.internet.url(),
      });

      expect(body).toContain(`You've been invited to ${workspaceName}`);
    },
  );
});
