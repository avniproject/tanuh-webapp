import { describe, expect, it } from "vitest";
import { SIGN_IN_ENDED, SignInEnded, noSignInLeft, signInEnded } from "./signInEnded";

describe("signInEnded", () => {
  it("is true for a sign-in that ended before sending, and for the server's 401", () => {
    expect(signInEnded(new SignInEnded("NO_ID_TOKEN"))).toBe(true);
    expect(signInEnded({ isAxiosError: true, response: { status: 401 } })).toBe(true);
    expect(signInEnded({ isAxiosError: true, response: { status: 403 } })).toBe(false);
    expect(signInEnded(new Error("x"))).toBe(false);
    expect(SIGN_IN_ENDED).toBe("Your sign-in has ended. Reload this page and sign in again. Do not use Sign out: it deletes forms not yet saved.");
  });
});

// SF011: "go back and open the form" is no help once the sign-in is over: nothing can be saved then.
describe("noSignInLeft", () => {
  const idp = (getToken: () => Promise<string>) => ({ getToken });

  it("is true only when the sign-in client has no token to give, not when it could not be asked", async () => {
    expect(await noSignInLeft(idp(() => Promise.resolve("t")))).toBe(false);
    expect(await noSignInLeft(idp(() => Promise.reject(new Error("NO_ID_TOKEN"))))).toBe(true);
    expect(await noSignInLeft(idp(() => Promise.reject(new Error("NOT_SIGNED_IN"))))).toBe(true);
    expect(await noSignInLeft(idp(() => Promise.reject(new Error("OTHER_USER"))))).toBe(true);
    expect(await noSignInLeft(idp(() => Promise.reject(new Error("A network error has occurred."))))).toBe(false);
  });
});
