import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import {
  AUTOSAVE_DELAY_MS,
  AUTOSAVE_MAX_WAIT_MS,
  AUTOSAVE_RETRY_MS,
  createAutosave,
  flushOpenForms,
  onItsWay,
  openCase,
  stopSavers,
  type AutosaveState,
  type SaveOutcome,
} from "./autosave";

type Form = "assessment" | "imaging";
const p = (answers: Answers) => ({ answers });
const SAVED: SaveOutcome = { state: "saved" };
function setup(outcome: SaveOutcome = SAVED) {
  const save = vi.fn<(form: Form, payload: { answers: Answers }) => Promise<SaveOutcome>>().mockResolvedValue(outcome);
  const states: string[] = [];
  const auto = createAutosave<Form, { answers: Answers }>({
    save,
    onState: (f: Form, s: AutosaveState | null, reason?: string) => states.push(`${f}:${s}${reason ? ` (${reason})` : ""}`),
  });
  return { save, states, auto };
}
/** The same, as a page puts it on the list of savers. */
function saver(outcome: SaveOutcome = SAVED) {
  const { save, auto } = setup(outcome);
  return { save, auto: { ...auto, errand: () => null, forget: vi.fn(() => void auto.stop()) } };
}
/** A page on which something was asked for, a submit say, that ends when told to. */
function busySaver() {
  let end: (went: boolean) => void = () => {};
  let errand: Promise<boolean> | null = new Promise<boolean>((r) => (end = r)).finally(() => (errand = null));
  return { end: (went: boolean) => end(went), auto: { ...saver().auto, errand: () => errand, flush: async () => void (await errand) } };
}
/** A save that ends when told to. */
function held() {
  let end: (o: SaveOutcome) => void = () => {};
  const promise = new Promise<SaveOutcome>((r) => (end = r));
  return { promise, end: (o: SaveOutcome = SAVED) => end(o) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("autosave", () => {
  it("sends a form once she has stopped changing it for a while", async () => {
    const { save, auto, states } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    auto.changed("imaging", p({ a: 2 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([["imaging", p({ a: 2 })]]);
    expect(states).toEqual(["imaging:waiting", "imaging:saving", "imaging:saved"]); // each told once
  });

  // 22 Dec 2026: someone typing without a pause had nothing in Avni until the first one.
  it("sends at least once a minute while she goes on changing it", async () => {
    const { save, auto } = setup();
    const type = async (ms: number) => {
      for (let at = 0; at < ms; at += 5_000) {
        auto.changed("imaging", p({ a: Date.now() }), {});
        await vi.advanceTimersByTimeAsync(5_000);
      }
    };
    await type(AUTOSAVE_MAX_WAIT_MS);
    expect(save).toHaveBeenCalledTimes(1);
    await type(AUTOSAVE_MAX_WAIT_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("does not try with every key while there is no connection", async () => {
    const { save, auto } = setup({ state: "retry" });
    for (let key = 0; key < 60; key++) {
      auto.changed("imaging", p({ a: key }), {});
      await vi.advanceTimersByTimeAsync(3_000);
    }
    expect(save).toHaveBeenCalledTimes(3); // three minutes
  });

  it("sends nothing for a form that says what Avni already holds, or whose change was undone", async () => {
    const { save, auto, states } = setup();
    auto.changed("imaging", p({ a: 1, b: "" }), { a: 1 });
    auto.changed("assessment", p({ a: 2 }), { a: 1 });
    auto.changed("assessment", p({ a: 1 }), { a: 1 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 3);
    await auto.flush();
    expect(save).not.toHaveBeenCalled();
    expect(states).toEqual(["assessment:waiting", "assessment:null"]);
  });

  it("sends at once on a flush, and not again when the timer would have run", async () => {
    const { save, auto } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    auto.changed("assessment", p({ b: 1 }), {});
    expect(auto.idle()).toBe(false);
    await auto.flush();
    expect(auto.idle()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 3);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("sends what was typed during a save in a second save, never beside the first", async () => {
    const { save, auto, states } = setup();
    const first = held();
    save.mockReturnValueOnce(first.promise);
    auto.changed("imaging", p({ a: 1 }), {});
    void auto.flush();
    auto.changed("imaging", p({ a: 2 }), {});
    const again = auto.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    first.end();
    await again;
    expect(save.mock.calls.map((c) => c[1])).toEqual([p({ a: 1 }), p({ a: 2 })]);
    expect(states[states.length - 1]).toBe("imaging:saved");
  });

  // The line under the form went on saying "Draft saved to Avni at 10:30" with a newer answer above it.
  it("says that a form has something waiting also while another form is being sent", async () => {
    const { save, auto, states } = setup();
    auto.changed("assessment", p({ a: 1 }), {});
    await auto.flush();
    const imaging = held();
    save.mockReturnValueOnce(imaging.promise);
    auto.changed("imaging", p({ b: 1 }), {});
    const sent = auto.flush();
    await vi.advanceTimersByTimeAsync(0);
    auto.changed("assessment", p({ a: 2 }), {});
    auto.changed("imaging", p({ b: 2 }), {}); // this is the one on its way: what it is, the end of its save says
    expect(states.slice(3)).toEqual(["imaging:waiting", "imaging:saving", "assessment:waiting"]);
    imaging.end();
    await sent;
    expect(states.slice(6)).toEqual(["imaging:waiting"]);
  });

  it("sends a change taken back during the save, since Avni now holds it", async () => {
    const { save, auto } = setup();
    const first = held();
    save.mockReturnValueOnce(first.promise);
    auto.changed("imaging", p({ a: 1 }), {});
    void auto.flush();
    auto.changed("imaging", p({}), {});
    first.end();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save.mock.calls.map((c) => c[1])).toEqual([p({ a: 1 }), p({})]);
  });

  it("lets a submit wait for the running save, and sends nothing beside it", async () => {
    const { save, auto } = setup();
    const first = held();
    save.mockReturnValueOnce(first.promise);
    auto.changed("imaging", p({ a: 1 }), {});
    void auto.flush();
    auto.changed("imaging", p({ a: 2 }), {});
    let ready = false;
    const paused = auto.pause().then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toBe(false);
    first.end();
    await paused;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).toHaveBeenCalledTimes(1);
    // The submit failed: the change still goes.
    auto.resume();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("tries again when Avni was not reached, a thrown failure included", async () => {
    const { save, auto, states } = setup();
    save.mockResolvedValueOnce({ state: "retry" }).mockRejectedValueOnce(new Error("offline"));
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    expect(states[states.length - 1]).toBe("imaging:retry");
    expect(auto.holds("imaging", { a: 1 })).toBe(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(save).toHaveBeenCalledTimes(3);
    expect(states[states.length - 1]).toBe("imaging:saved");
    expect(auto.holds("imaging", { a: 1 })).toBe(true);
  });

  it("sends a change taken back after a save without an answer, since Avni may hold it", async () => {
    for (const [unsure, saves] of [[true, 2], [undefined, 1]] as const) {
      const { save, auto } = setup();
      save.mockResolvedValueOnce({ state: "retry", unsure });
      auto.changed("imaging", p({ a: 1 }), {});
      await auto.flush();
      auto.changed("imaging", p({}), {});
      expect(auto.holds("imaging", {})).toBe(!unsure);
      await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
      expect([unsure, save.mock.calls.length]).toEqual([unsure, saves]);
    }
  });

  // 22 Dec 2026: a save that Avni refused went again every minute, and the page never said why.
  it("stops when Avni refuses, says why until a save goes in, and tries again only with other answers", async () => {
    const { save, auto, states } = setup();
    save.mockResolvedValueOnce({ state: "refused", message: "No access" });
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    auto.changed("imaging", p({ a: 1, b: "" }), {}); // redrawn
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 3);
    await auto.flush();
    expect(save).toHaveBeenCalledTimes(1);
    auto.changed("imaging", p({ a: 2 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
    expect(states).toEqual(["imaging:waiting", "imaging:saving", "imaging:refused (No access)", "imaging:waiting (No access)", "imaging:saving (No access)", "imaging:saved"]);
  });

  it("stops for a form a colleague saved, and goes on with the others", async () => {
    const { save, auto, states } = setup();
    save.mockResolvedValueOnce({ state: "conflict", message: "Saved by dr.b" });
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    expect(states[states.length - 1]).toBe("imaging:conflict (Saved by dr.b)");
    auto.changed("imaging", p({ a: 2 }), {});
    auto.changed("assessment", p({ b: 1 }), {});
    await auto.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(save.mock.calls.map((c) => c[0])).toEqual(["imaging", "assessment"]);
  });

  it("judges a form anew once Avni holds another version of it", async () => {
    const { save, auto, states } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    auto.forget("imaging");
    auto.forget("assessment"); // never changed here: there is nothing to forget, or to tell
    expect(states[states.length - 1]).toBe("imaging:null");
    expect(auto.holds("imaging", { a: 1 })).toBe(false);
    auto.changed("imaging", p({ a: 1 }), { a: 2 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("forgets everything when the page is read afresh", async () => {
    const { save, auto } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    auto.reset();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).not.toHaveBeenCalled();
    expect(auto.latest("imaging")).toBeNull();
  });

  it("lets the page be read afresh once a save on its way has ended, or has taken too long", async () => {
    for (const [ends, after] of [[true, 0], [false, 10_000]] as const) {
      const { save, auto } = setup();
      const sending = held();
      save.mockReturnValueOnce(sending.promise);
      auto.changed("imaging", p({ a: 1 }), {});
      void auto.flush();
      let ready = false;
      const reset = (async () => {
        await auto.reset();
        ready = true;
      })();
      await vi.advanceTimersByTimeAsync(Math.max(0, after - 1));
      expect(ready).toBe(false);
      if (ends) sending.end();
      await vi.advanceTimersByTimeAsync(1);
      expect(ready).toBe(true);
      await reset;
    }
  });

  it("sends nothing any more once it is stopped, not even after it is resumed or read afresh", async () => {
    const { save, auto } = setup();
    const first = held();
    save.mockReturnValueOnce(first.promise);
    auto.changed("imaging", p({ a: 1 }), {});
    void auto.flush();
    let ended = false;
    const stopped = auto.stop().then(() => (ended = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(false);
    first.end();
    await stopped;
    auto.resume();
    auto.reset();
    auto.changed("imaging", p({ a: 2 }), {});
    await auto.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

// 22 Dec 2026: a case left and opened again at once was saved by both pages, and the second took the first for a colleague.
describe("the one saver of a case", () => {
  const CASE = "1071|dr-a|scr-1";
  const setup = saver;
  afterEach(stopSavers);

  it("is the page that has it open: it waits for a save on its way from the page before, which sends no more", async () => {
    const [before, after] = [setup(), setup()];
    const first = held();
    before.save.mockReturnValueOnce(first.promise);
    const { leave } = openCase(CASE, before.auto);
    before.auto.changed("imaging", p({ a: 1 }), {});
    leave();
    before.auto.changed("imaging", p({ a: 2 }), {}); // typed while it was being sent: it waits in the browser's copy
    let ready = false;
    const opened = openCase(CASE, after.auto).ready.then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(ready).toBe(false);
    expect(before.auto.forget).not.toHaveBeenCalled(); // it still notes how that save ended
    first.end();
    await opened;
    after.auto.changed("imaging", p({ a: 2 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect([before.save.mock.calls.length, after.save.mock.calls.length]).toEqual([1, 1]);
  });

  it("does not wait for ever: the copies are its own from then on", async () => {
    const [before, after] = [setup(), setup()];
    before.save.mockReturnValue(held().promise);
    openCase(CASE, before.auto).leave();
    before.auto.changed("imaging", p({ a: 1 }), {});
    void before.auto.flush();
    let ready = false;
    void openCase(CASE, after.auto).ready.then(() => (ready = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(ready).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ready).toBe(true);
    expect(before.auto.forget).toHaveBeenCalledWith(true); // nor does it send that save, if it has not left yet
    expect(after.auto.forget).not.toHaveBeenCalled();
  });

  it("goes on after a page that React mounts twice, and waits for no other case", async () => {
    const { auto, save } = setup();
    openCase(CASE, auto).leave();
    const { ready } = openCase(CASE, auto);
    await ready;
    await vi.advanceTimersByTimeAsync(0);
    expect(auto.forget).not.toHaveBeenCalled();
    auto.changed("imaging", p({ a: 1 }), {});
    await flushOpenForms(); // still listed: signing out sends what it has
    expect(save).toHaveBeenCalledTimes(1);
    const other = setup();
    other.save.mockReturnValue(held().promise);
    other.auto.changed("imaging", p({ a: 1 }), {});
    openCase("1071|dr-a|scr-2", other.auto).leave();
    await openCase(CASE, setup().auto).ready;
  });
});

describe("signing out", () => {
  const setup = saver;
  afterEach(stopSavers);

  it("sends what every case opened here still has waiting, one already left included", async () => {
    const [left, open] = [setup(), setup()];
    left.save.mockResolvedValueOnce({ state: "retry" }); // no connection as the case was left
    left.auto.changed("imaging", p({ a: 1 }), {});
    openCase("a", left.auto).leave();
    openCase("b", open.auto);
    open.auto.changed("assessment", p({ b: 1 }), {});
    await vi.advanceTimersByTimeAsync(0);
    await flushOpenForms();
    expect([left.save.mock.calls.length, open.save.mock.calls.length]).toEqual([2, 1]);
  });

  it("does not wait for ever, nor fail with the save", async () => {
    const [hanging, failing] = [setup(), setup()];
    hanging.save.mockReturnValue(held().promise);
    failing.save.mockRejectedValue(new Error("offline"));
    for (const [key, { auto }] of [["a", hanging], ["b", failing]] as const) {
      openCase(key, auto);
      auto.changed("imaging", p({ a: 1 }), {});
    }
    let done = false;
    void flushOpenForms().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  // 22 Dec 2026: signing out cut off a submit on its way, and nobody was told.
  it("waits for what was asked for in a case, and says when that did not go in", async () => {
    for (const went of [true, false]) {
      const { auto, end } = busySaver();
      openCase("a", auto);
      openCase("b", setup().auto);
      let last: unknown = "not known yet";
      const flushed = flushOpenForms().then((l) => (last = l));
      await vi.advanceTimersByTimeAsync(9_999);
      expect(last).toBe("not known yet");
      end(went);
      await flushed;
      expect(last).toBe(went ? null : "failed");
    }
  });

  it("says when that is still on its way after a while", async () => {
    openCase("a", busySaver().auto);
    let last: unknown;
    void flushOpenForms().then((l) => (last = l));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(last).toBe("going");
  });

  // 23 Dec 2026: signed out right after Complete on a High Risk oral case, its referral visit was never booked.
  it("waits as well for work that belongs to no breast case, and has nothing to say of it once it has ended", async () => {
    const until = <T,>(work: Promise<T>) => work.then((last) => last, () => "threw");
    const [went, refused, broke] = [true, false, new Error("offline")].map((end) => {
      let done: () => void = () => {};
      const work = new Promise<boolean>((yes, no) => (done = () => (end instanceof Error ? no(end) : yes(end))));
      return { work, done };
    });
    for (const [{ work, done }, says] of [[went, null], [refused, "failed"], [broke, "failed"]] as const) {
      work.catch(() => undefined); // the page has its own word for it
      onItsWay(work);
      const last = until(flushOpenForms());
      await vi.advanceTimersByTimeAsync(9_000);
      done();
      expect(await last).toBe(says);
      expect(await flushOpenForms()).toBeNull();
    }
    onItsWay(new Promise(() => {}));
    const last = until(flushOpenForms());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await last).toBe("going");
    expect(stopSavers).not.toThrow();
  });

  it("makes them all forget, so nothing is sent or kept once the next user is signing in", async () => {
    const { auto, save } = setup({ state: "retry" });
    openCase("a", auto);
    auto.changed("imaging", p({ a: 1 }), {});
    stopSavers();
    expect(auto.forget).toHaveBeenCalledWith(); // no other page has it
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 3);
    await flushOpenForms();
    expect(save).not.toHaveBeenCalled();
  });
});
