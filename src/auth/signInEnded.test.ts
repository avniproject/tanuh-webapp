import { describe, expect, it } from "vitest";
import { SIGN_IN_ENDED, SignInEnded, signInEnded } from "./signInEnded";

describe("signInEnded", () => {
  it("is true for a sign-in that ended before sending, and for the server's 401", () => {
    expect(signInEnded(new SignInEnded("NO_ID_TOKEN"))).toBe(true);
    expect(signInEnded({ isAxiosError: true, response: { status: 401 } })).toBe(true);
    expect(signInEnded({ isAxiosError: true, response: { status: 403 } })).toBe(false);
    expect(signInEnded(new Error("x"))).toBe(false);
    expect(SIGN_IN_ENDED).toBe("Your sign-in has ended. Reload this page and sign in again. Do not use Sign out: it deletes forms not yet saved.");
  });
});
