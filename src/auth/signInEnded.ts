/**
 * The sign-in ended before a request could be sent: the sign-in client had no token to attach and
 * could not get one (Cognito's "NO_ID_TOKEN", Keycloak's "NOT_SIGNED_IN"). Thrown by the shared
 * client's request step (httpClient.ts), so callers can say "sign in again" rather than blame the
 * connection or the server.
 */
export class SignInEnded extends Error {}
