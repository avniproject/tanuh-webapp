import { Amplify } from "aws-amplify";
import {
  confirmResetPassword,
  fetchAuthSession,
  getCurrentUser,
  resetPassword,
  signIn,
  signOut,
} from "aws-amplify/auth";
import type { InternalAxiosRequestConfig } from "axios";
import type { CognitoDetails } from "./IdpDetails";
import { AUTH_TOKEN_KEY, AUTH_USERNAME_KEY } from "./IdpDetails";
import type { IdpClient } from "./IdpClient";

export class CognitoClient implements IdpClient {
  readonly needsCredentialForm = true;
  readonly supportsPasswordReset = true;
  private username: string | null = null;
  /** Whose tab this is: the user of its first token. Amplify keeps one sign-in for the whole browser, whoever signed in last. */
  private subject: string | null = null;
  /** They signed out in another tab. A sign-in that only ran out is no such end: they sign in again, and go on here. */
  private signedOut = false;

  /** `onUserGone`: this tab's user signed out in another tab, or somebody else signed in there. Nothing goes to Avni from here any more. */
  constructor(
    details: CognitoDetails,
    private readonly onUserGone: () => void,
  ) {
    Amplify.configure({
      Auth: {
        Cognito: {
          userPoolId: details.poolId,
          userPoolClientId: details.clientId,
          loginWith: { username: true },
        },
      },
    });
    this.username = localStorage.getItem(AUTH_USERNAME_KEY);
    // Written at every sign-in and removed at a sign-out, so a tab nobody is working in hears of one in another tab too.
    window.addEventListener("storage", (event) => {
      if (event.key !== AUTH_USERNAME_KEY) return;
      this.signedOut = event.newValue === null;
      this.getToken().catch(() => undefined);
    });
  }

  async tryRestoreSession(): Promise<boolean> {
    try {
      await this.getToken();
      try {
        const user = await getCurrentUser();
        this.setUsername(user.username);
      } catch {
        // Best effort — the session is valid, username display is non-critical.
      }
      return true;
    } catch {
      return false;
    }
  }

  async signIn(username?: string, password?: string): Promise<void> {
    if (!username || !password) throw new Error("Username and password are required");
    try {
      await this.runSignIn(username, password);
    } catch (err) {
      // Amplify v6 throws this when its local store still has an authenticated
      // user record — e.g. our restore path returned false but Amplify's cache
      // hasn't been cleared. Reset Amplify state and retry once.
      if (err instanceof Error && err.name === "UserAlreadyAuthenticatedException") {
        try {
          await signOut();
        } catch {
          // signOut failures here are not actionable — proceed to retry.
        }
        await this.runSignIn(username, password);
        return;
      }
      throw err;
    }
  }

  private async runSignIn(username: string, password: string): Promise<void> {
    const result = await signIn({ username, password });
    if (!result.isSignedIn) {
      const step = result.nextStep?.signInStep;
      throw new Error(
        step === "CONFIRM_SIGN_IN_WITH_NEW_PASSWORD_REQUIRED"
          ? "This account needs a new password before first use. Sign in once to the TANUH SAMVIT mobile app to set it, then sign in here with the new password."
          : `Additional sign-in step required: ${step}`,
      );
    }
    this.setUsername(username);
    this.subject = null;
    await this.getToken();
  }

  async getToken(): Promise<string> {
    const idToken = (await fetchAuthSession()).tokens?.idToken;
    if (!idToken) {
      if (this.signedOut && this.subject) this.onUserGone();
      throw new Error("NO_ID_TOKEN");
    }
    const subject = idToken.payload.sub ?? null;
    this.subject ??= subject;
    if (subject !== this.subject) {
      this.onUserGone();
      throw new Error("OTHER_USER");
    }
    const token = idToken.toString();
    localStorage.setItem(AUTH_TOKEN_KEY, token);
    return token;
  }

  async attachAuthHeader(config: InternalAxiosRequestConfig): Promise<void> {
    const token = await this.getToken();
    config.headers.set("AUTH-TOKEN", token);
  }

  async signOut(): Promise<void> {
    try {
      await signOut();
    } finally {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      localStorage.removeItem(AUTH_USERNAME_KEY);
      this.username = null;
    }
  }

  getUsername(): string | null {
    return this.username;
  }

  async requestPasswordReset(username: string): Promise<void> {
    if (!username) throw new Error("Username is required");
    await resetPassword({ username });
  }

  async confirmPasswordReset(username: string, code: string, newPassword: string): Promise<void> {
    if (!username || !code || !newPassword) throw new Error("Username, code and new password are required");
    await confirmResetPassword({ username, confirmationCode: code, newPassword });
  }

  private setUsername(username: string): void {
    this.username = username;
    localStorage.setItem(AUTH_USERNAME_KEY, username);
  }
}
