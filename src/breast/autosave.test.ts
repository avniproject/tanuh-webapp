import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS, createAutosave, flushOpenForms, registerOpenForms, type AutosaveState, type SaveOutcome } from "./autosave";

type Form = "assessment" | "imaging";
const p = (answers: Answers) => ({ answers });
function setup(outcome: SaveOutcome = "saved") {
  const save = vi.fn<(form: Form, payload: { answers: Answers }) => Promise<SaveOutcome>>().mockResolvedValue(outcome);
  const states: string[] = [];
  const auto = createAutosave<Form, { answers: Answers }>({ save, onState: (f: Form, s: AutosaveState) => states.push(`${f}:${s}`) });
  return { save, states, auto };
}
/** A save that ends when told to. */
function held() {
  let end: (o: SaveOutcome) => void = () => {};
  const promise = new Promise<SaveOutcome>((r) => (end = r));
  return { promise, end: (o: SaveOutcome) => end(o) };
}

describe("autosave", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("sends a form once she has stopped changing it for a while", async () => {
    const { save, auto, states } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    auto.changed("imaging", p({ a: 2 }), {});
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save.mock.calls).toEqual([["imaging", p({ a: 2 })]]);
    expect(states).toEqual(["imaging:waiting", "imaging:waiting", "imaging:saving", "imaging:saved"]);
  });

  it("sends nothing for a form that says what Avni already holds, or whose change was undone", async () => {
    const { save, auto } = setup();
    auto.changed("imaging", p({ a: 1, b: "" }), { a: 1 });
    auto.changed("assessment", p({ a: 2 }), { a: 1 });
    auto.changed("assessment", p({ a: 1 }), { a: 1 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 3);
    await auto.flush();
    expect(save).not.toHaveBeenCalled();
  });

  it("sends at once on a flush, and not again when the timer would have run", async () => {
    const { save, auto } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    auto.changed("assessment", p({ b: 1 }), {});
    await auto.flush();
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
    first.end("saved");
    await again;
    expect(save.mock.calls.map((c) => c[1])).toEqual([p({ a: 1 }), p({ a: 2 })]);
    expect(states[states.length - 1]).toBe("imaging:saved");
  });

  it("sends a change taken back during the save, since Avni now holds it", async () => {
    const { save, auto } = setup();
    const first = held();
    save.mockReturnValueOnce(first.promise);
    auto.changed("imaging", p({ a: 1 }), {});
    void auto.flush();
    auto.changed("imaging", p({}), {});
    first.end("saved");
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
    first.end("saved");
    await paused;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).toHaveBeenCalledTimes(1);
    // The submit failed: the change still goes.
    auto.resume();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("tries again after a failure, a thrown one included", async () => {
    const { save, auto, states } = setup();
    save.mockResolvedValueOnce("failed").mockRejectedValueOnce(new Error("offline"));
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    expect(states[states.length - 1]).toBe("imaging:failed");
    expect(auto.holds("imaging", { a: 1 })).toBe(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(save).toHaveBeenCalledTimes(3);
    expect(states[states.length - 1]).toBe("imaging:saved");
    expect(auto.holds("imaging", { a: 1 })).toBe(true);
  });

  it("stops for a form a colleague saved, and goes on with the others", async () => {
    const { save, auto } = setup();
    save.mockResolvedValueOnce("conflict");
    auto.changed("imaging", p({ a: 1 }), {});
    await auto.flush();
    auto.changed("imaging", p({ a: 2 }), {});
    auto.changed("assessment", p({ b: 1 }), {});
    await auto.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(save.mock.calls.map((c) => c[0])).toEqual(["imaging", "assessment"]);
  });

  it("forgets everything when the page is read afresh", async () => {
    const { save, auto } = setup();
    auto.changed("imaging", p({ a: 1 }), {});
    auto.reset();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(save).not.toHaveBeenCalled();
    expect(auto.latest("imaging")).toBeNull();
  });
});

describe("signing out with a case open", () => {
  it("waits for the open page's save, and for nothing once the page is closed", async () => {
    const flush = vi.fn().mockResolvedValue(undefined);
    const close = registerOpenForms(flush);
    await flushOpenForms();
    expect(flush).toHaveBeenCalledTimes(1);
    close();
    await flushOpenForms();
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("does not wait for ever, nor fail with the save", async () => {
    const close = registerOpenForms(() => new Promise(() => {}));
    await flushOpenForms(5);
    close();
    const close2 = registerOpenForms(() => Promise.reject(new Error("offline")));
    await flushOpenForms();
    close2();
  });
});
