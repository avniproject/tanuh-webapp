import { AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStorage } from "@/breast/__fixtures__/memoryStorage";
import { CognitoClient } from "./CognitoClient";
import { AUTH_TOKEN_KEY, AUTH_USERNAME_KEY } from "./IdpDetails";

// Amplify keeps one sign-in for the whole browser and reads it again for every token: whoever signed in last, in any tab.
const browser = vi.hoisted(() => ({ user: null as string | null, tokens: 0 }));
vi.mock("aws-amplify", () => ({ Amplify: { configure: () => undefined } }));
vi.mock("aws-amplify/auth", () => ({
  fetchAuthSession: async () => {
    const { user } = browser;
    return user ? { tokens: { idToken: { payload: { sub: `id of ${user}` }, toString: () => `${user}, token ${++browser.tokens}` } } } : {};
  },
  getCurrentUser: async () => ({ username: browser.user }),
  signIn: async ({ username }: { username: string }) => {
    browser.user = username;
    return { isSignedIn: true };
  },
  signOut: async () => void (browser.user = null),
}));

let events: EventTarget;
beforeEach(() => {
  Object.assign(browser, { user: null, tokens: 0 });
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("window", (events = new EventTarget()));
});
afterEach(() => void vi.unstubAllGlobals());

/** A tab of the app, and whether it was told that the browser is somebody else's now. */
function openTab() {
  const passedOn = vi.fn();
  return { client: new CognitoClient({ poolId: "p", clientId: "c", region: "r" }, passedOn), passedOn };
}
/** Something is written to the browser's storage in another tab. */
const written = async (key: string, newValue: string | null) => {
  events.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
  await new Promise((done) => setTimeout(done));
};
/** Another tab signs somebody in, or out. */
const elsewhere = (user: string | null) => {
  browser.user = user;
  return written(AUTH_USERNAME_KEY, user);
};
async function sent(client: CognitoClient): Promise<unknown> {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  await client.attachAuthHeader(config);
  return config.headers.get("AUTH-TOKEN");
}

// SF005: a tab left open went on under the name it was opened for, and saved as the colleague who had signed in since.
describe("the user of a tab", () => {
  it("is the one it was opened for: nothing goes out as a colleague who signed in since", async () => {
    browser.user = "dr.a";
    const { client, passedOn } = openTab();
    expect(await client.tryRestoreSession()).toBe(true);
    expect(await sent(client)).toBe("dr.a, token 2");
    browser.user = "dr.b"; // and this tab was not told
    await expect(sent(client)).rejects.toThrow("OTHER_USER");
    await expect(client.getToken()).rejects.toThrow("OTHER_USER");
    expect(localStorage.getItem(AUTH_TOKEN_KEY)).toBe("dr.a, token 2");
    expect(passedOn).toHaveBeenCalled();
  });

  it("is found to be gone as soon as a colleague signs in in another tab", async () => {
    browser.user = "dr.a";
    const { client, passedOn } = openTab();
    await client.tryRestoreSession();
    await elsewhere("dr.b");
    expect(passedOn).toHaveBeenCalledTimes(1);
  });

  // 23 Dec 2026: the tab went on showing her patient, and kept what the next person typed there under her name.
  it("is gone once they sign out in another tab, and at every try to send something after that", async () => {
    browser.user = "dr.a";
    const { client, passedOn } = openTab();
    await client.tryRestoreSession();
    await elsewhere(null);
    expect(passedOn).toHaveBeenCalledTimes(1);
    await expect(sent(client)).rejects.toThrow("NO_ID_TOKEN"); // a file was on its way, and the page waited for it
    expect(passedOn).toHaveBeenCalledTimes(2);
  });

  it("is still theirs when their sign-in only ran out: the page says so, and keeps what is on it", async () => {
    browser.user = "dr.a";
    const { client, passedOn } = openTab();
    await client.tryRestoreSession();
    browser.user = null;
    await expect(client.getToken()).rejects.toThrow("NO_ID_TOKEN");
    await elsewhere("dr.a"); // signed in again in another tab
    expect(await sent(client)).toMatch(/^dr\.a/);
    await written(AUTH_TOKEN_KEY, "dr.a, token 7"); // renewed there
    expect(passedOn).not.toHaveBeenCalled();
  });

  it("is nobody while it shows the sign-in form: signing out elsewhere leaves what is typed there alone", async () => {
    const { client, passedOn } = openTab();
    expect(await client.tryRestoreSession()).toBe(false);
    await elsewhere(null);
    expect(passedOn).not.toHaveBeenCalled();
  });

  it("is whoever signs in in the tab itself", async () => {
    const { client, passedOn } = openTab();
    expect(await client.tryRestoreSession()).toBe(false);
    await elsewhere("dr.a"); // while this tab shows the sign-in form
    await client.signIn("dr.b", "secret");
    expect(await sent(client)).toMatch(/^dr\.b/);
    await client.signOut();
    await client.signIn("dr.c", "secret");
    expect(await sent(client)).toMatch(/^dr\.c/);
    expect(client.getUsername()).toBe("dr.c");
    expect(passedOn).not.toHaveBeenCalled();
  });
});
