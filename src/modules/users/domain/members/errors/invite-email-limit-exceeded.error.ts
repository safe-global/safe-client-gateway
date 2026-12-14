// SPDX-License-Identifier: FSL-1.1-MIT

/** Invitations whose emails would take the Workspace over its invitation email limit. */
export class InviteEmailLimitExceededError extends Error {
  public constructor() {
    super(
      'This workspace has reached its limit of invitation emails. Try again later.',
    );
  }
}
