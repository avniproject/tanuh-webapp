/**
 * The sign-in ended before a request could be sent: the sign-in client had no token to attach and
 * could not get one (Cognito's "NO_ID_TOKEN", Keycloak's "NOT_SIGNED_IN"), or only the token of
 * somebody who has signed in to this browser since ("OTHER_USER"). Thrown by the shared client's
 * request step (httpClient.ts), so callers can say "sign in again" rather than blame the connection
 * or the server.
 */
export class SignInEnded extends Error {}

/** What the sign-in clients throw when there is no token to be had: nothing else means the sign-in ended. */
export const NO_TOKEN = new Set(["NO_ID_TOKEN", "NOT_SIGNED_IN", "OTHER_USER"]);

/** Whether a failure means the person has to sign in again: ended before sending, or the server's 401. */
export function signInEnded(err: unknown): boolean {
  return err instanceof SignInEnded || (err as { response?: { status?: number } } | null)?.response?.status === 401;
}

/** Whether there is no sign-in left to save anything with. Without a connection it cannot be told, and the answer is no. */
export async function noSignInLeft(idp: { getToken: () => Promise<string> }): Promise<boolean> {
  return idp.getToken().then(
    () => false,
    (err: unknown) => err instanceof Error && NO_TOKEN.has(err.message),
  );
}

/** The line for a page that could not load because the sign-in ended. A reload keeps unsaved forms; Sign out does not. */
export const SIGN_IN_ENDED = "Your sign-in has ended. Reload this page and sign in again. Do not use Sign out: it deletes forms not yet saved.";
