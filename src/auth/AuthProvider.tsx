import { stopSavers } from "@/breast/autosave";
import { useEffect, useState, type ReactNode } from "react";
import axios from "axios";
import { bindIdp, fetchIdpDetails, http } from "./httpClient";
import { createIdpClient } from "./IdpFactory";
import type { IdpDetails } from "./IdpDetails";
import type { IdpClient } from "./IdpClient";
import { AuthContext, type AuthState, type MeResponse } from "./authContext";
import { clearCatchmentCache, clearUserNameCache } from "@/api/impl";
import { clearCatchment } from "@/api/catchment";
import { bindEncounterCacheScope, clearEncounterCacheScope } from "@/api/encounters";
import { clearListStates } from "@/api/listState";
import { uploadsGoing, whenUploadsChange } from "@/api/uploadsGoing";
import { ownReviewDrafts } from "@/forms/reviewDrafts";
import { forgetUnsentWork } from "./unsentWork";

async function loadMe(): Promise<MeResponse> {
  const response = await http.get<MeResponse>("/me");
  return response.data;
}

/** The page is this user's from now on. */
function enter(user: MeResponse): void {
  bindEncounterCacheScope(user);
  ownReviewDrafts(window.sessionStorage, user.userUUID);
}

/**
 * This tab's user signed out in another tab, or somebody else signed in there: this one starts afresh, at the sign-in
 * form or as theirs. What its user was filling in waits in the browser for them (drafts.ts), unless signing out deleted
 * it. A file on its way is let in first (lookAgain).
 */
function passOn(): void {
  if (!uploadsGoing()) window.location.reload();
}

/**
 * Once the last file on its way has ended, looks whose sign-in it is by now: on a submitted form nothing else would ask.
 * A second later, as the form has the file then, and the browser its copy.
 */
const lookAgain = (client: IdpClient): (() => void) =>
  whenUploadsChange(() => {
    if (!uploadsGoing()) setTimeout(() => void client.getToken().catch(() => undefined), 1000);
  });

function isUnauthorized(err: unknown): boolean {
  return axios.isAxiosError(err) && err.response?.status === 401;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });
  const [idp, setIdp] = useState<IdpClient | null>(null);

  useEffect(() => {
    let cancelled = false;
    let stopLooking = () => {};

    (async () => {
      let client: IdpClient | null = null;
      try {
        const details = await fetchIdpDetails<IdpDetails>();
        client = createIdpClient(details, passOn);
        bindIdp(client);
        if (!cancelled) stopLooking = lookAgain(client);
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : "Unknown auth error";
        setState({ status: "error", message });
        return;
      }

      if (cancelled) return;
      setIdp(client);

      let restored = false;
      try {
        restored = await client.tryRestoreSession();
      } catch {
        // Treat unexpected restore failures as "needs login" rather than a
        // fatal error — the user has a working path forward via the login form.
        restored = false;
      }
      if (cancelled) return;

      if (!restored) {
        setState({ status: "needs_login", idp: client });
        return;
      }

      try {
        const user = await loadMe();
        enter(user);
        if (!cancelled) setState({ status: "ready", idp: client, user });
      } catch (err) {
        if (cancelled) return;
        if (isUnauthorized(err)) {
          // Session restored but the server rejected the token (expired /
          // revoked). Clear local state quietly and drop to the login form.
          try {
            await client.signOut();
          } catch {
            // signOut failures are not actionable here.
          }
          if (!cancelled) setState({ status: "needs_login", idp: client });
        } else {
          const message = err instanceof Error ? err.message : "Unknown auth error";
          setState({ status: "error", message });
        }
      }
    })();

    return () => {
      cancelled = true;
      stopLooking();
    };
  }, []);

  const signIn = async (username: string, password: string) => {
    if (!idp) throw new Error("IDP not initialised");
    await idp.signIn(username, password);
    const user = await loadMe();
    enter(user);
    setState({ status: "ready", idp, user });
  };

  const signOut = async () => {
    if (state.status === "ready") {
      clearCatchmentCache();
      clearUserNameCache();
      clearCatchment();
      clearEncounterCacheScope();
      clearListStates(window.sessionStorage); // sessionStorage survives the reload below
      // Answers Avni does not have go on an explicit sign-out, not when a session runs out. The button has asked first.
      stopSavers(); // the form still on the screen must not write its copy again
      forgetUnsentWork(window.localStorage, window.sessionStorage, state.user);
      await state.idp.signOut();
      setState({ status: "loading" });
      window.location.reload();
    }
  };

  const requestPasswordReset = async (username: string) => {
    if (!idp) throw new Error("IDP not initialised");
    await idp.requestPasswordReset(username);
  };

  const confirmPasswordReset = async (username: string, code: string, newPassword: string) => {
    if (!idp) throw new Error("IDP not initialised");
    await idp.confirmPasswordReset(username, code, newPassword);
  };

  return (
    <AuthContext.Provider value={{ state, signIn, signOut, requestPasswordReset, confirmPasswordReset }}>
      {children}
    </AuthContext.Provider>
  );
}
