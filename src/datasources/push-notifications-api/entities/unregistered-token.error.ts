// SPDX-License-Identifier: FSL-1.1-MIT

/**
 * The push provider no longer knows the token, so it can never be used again.
 *
 * Firebase reports this for a token that was valid before, for example:
 * - If the client app unregisters with FCM.
 * - If the client app is automatically unregistered, which can happen if the user
 *   uninstalls the application. For example, on iOS, if the APNs Feedback Service
 *   reported the APNs token as invalid.
 * - If the registration token expires (for example, Google might decide to refresh
 *   registration tokens, or the APNs token has expired for iOS devices).
 * - If the client app is updated but the new version is not configured to receive
 *   messages.
 *
 * For all these cases, remove the token and stop using it to send messages.
 *
 * @see https://firebase.google.com/docs/cloud-messaging/send-message#rest
 */
export class UnregisteredTokenError extends Error {
  constructor() {
    super('Push notification token is unregistered');
  }
}
