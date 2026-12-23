// Sends a clinician's unfinished form to Avni as a draft while she works, so a colleague at the same hospital can carry
// on with it. There is no Save draft button: this is the only thing that puts a draft in Avni. It knows nothing of
// React or of forms; the case page says how to save and what to show.
import type { Answers } from "@/forms/engine/answers";
import { sameAnswers } from "./drafts";

/**
 * How a save ended. "retry": Avni was not reached or had a fault, so it goes again by itself; `unsure`: it may be in all
 * the same. "refused": Avni would only refuse it again, so nothing goes until an answer changes. "conflict": someone else
 * saved the form meanwhile, and nothing more goes for it until the page is loaded again.
 */
export type SaveOutcome =
  | { state: "saved" }
  | { state: "retry"; unsure?: boolean }
  | { state: "refused" | "conflict"; message: string };
export type AutosaveState = "waiting" | "saving" | SaveOutcome["state"];

/** After the last change; while she goes on typing, a save goes at least this often; and after one that failed. */
export const AUTOSAVE_DELAY_MS = 20_000;
export const AUTOSAVE_MAX_WAIT_MS = 60_000;
export const AUTOSAVE_RETRY_MS = 60_000;

interface Slot<P> {
  /** The form as it stands on screen. */
  latest: P;
  /** The answers Avni holds, as far as this page knows. */
  baseline: Answers;
  dirty: boolean;
  /** A save got no answer, so Avni may hold something else than the baseline: one has to go in, even if the change was undone. */
  unsure: boolean;
  /** The answers Avni refused, and why it refused or the form conflicts. The reason is told until a save goes in. */
  refused: Answers | null;
  reason?: string;
  conflict: boolean;
  told: string | null;
}

export interface Autosave<F extends string, P> {
  /** The form changed. `baseline` is what Avni held when the page opened it; it counts only the first time. */
  changed: (form: F, payload: P, baseline: Answers) => void;
  /** Sends whatever is waiting now, and resolves when nothing is being sent. */
  flush: () => Promise<void>;
  /** Holds back further sends and waits for a running one: a submit is about to take over. */
  pause: () => Promise<void>;
  /** The submit did not go through: waiting changes are sent again as usual. */
  resume: () => void;
  /** Whether these answers are the ones last sent. */
  holds: (form: F, answers: Answers) => boolean;
  /** The form as it stands on screen, if it was changed on this page. */
  latest: (form: F) => P | null;
  /** Avni holds another version of this form now, which the page has taken in: nothing known of the form here applies any more. */
  forget: (form: F) => void;
  /**
   * The page is read afresh: nothing here applies any more. Resolves when a running save has ended, or has taken too
   * long. Read before that, the case would not say what became of it, and nobody would.
   */
  reset: () => Promise<void>;
  /** Nothing is waiting or being sent. */
  idle: () => boolean;
  /** Sends nothing ever again, and resolves when a running save has ended. */
  stop: () => Promise<void>;
}

export function createAutosave<F extends string, P extends { answers: Answers }>(options: {
  save: (form: F, payload: P) => Promise<SaveOutcome>;
  /** The form's state when it changes, null when nothing waits any more, and why the last save was not taken. */
  onState: (form: F, state: AutosaveState | null, reason?: string) => void;
  /** Whether two sets of answers to a form say the same, where the same can be said in two ways. */
  same?: (form: F, a: Answers, b: Answers) => boolean;
}): Autosave<F, P> {
  const { save, onState, same = (_, a, b) => sameAnswers(a, b) } = options;
  let slots = new Map<F, Slot<P>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let sending: F | null = null;
  let paused = false;
  let stopped = false;
  // When the oldest change was made that no save has been tried for.
  let since: number | null = null;

  const disarm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const arm = (ms: number) => {
    disarm();
    if (!paused) timer = setTimeout(() => void flush(), ms);
  };
  const tell = (form: F, slot: Slot<P>, state: AutosaveState | null) => {
    const told = `${state}|${slot.reason ?? ""}`;
    if (slot.told === told) return;
    slot.told = told;
    onState(form, state, slot.reason);
  };
  const waits = (form: F, s: Slot<P>) => s.dirty && !s.conflict && !(s.refused && same(form, s.latest.answers, s.refused));
  const waiting = () => [...slots].filter(([form, s]) => waits(form, s));

  // One save at a time, each form once: a form changed again while it was being sent waits for the next round.
  const round = async () => {
    let failed = false;
    since = null;
    for (const [form, slot] of waiting()) {
      if (paused) break;
      if (slots.get(form) !== slot) continue; // reset while an earlier form was being sent
      const sent = slot.latest;
      sending = form;
      tell(form, slot, "saving");
      const outcome = await save(form, sent).catch((): SaveOutcome => ({ state: "retry" }));
      sending = null;
      if (slots.get(form) !== slot) continue; // reset while it was being sent
      if (outcome.state === "saved") {
        Object.assign(slot, { baseline: sent.answers, unsure: false, refused: null, reason: undefined, dirty: !same(form, slot.latest.answers, sent.answers) });
        tell(form, slot, slot.dirty ? "waiting" : "saved");
      } else if (outcome.state === "retry") {
        failed = true;
        if (outcome.unsure) slot.unsure = slot.dirty = true;
        tell(form, slot, slot.dirty ? "retry" : null);
      } else {
        slot.reason = outcome.message;
        if (outcome.state === "conflict") slot.conflict = true;
        else slot.refused = sent.answers;
        tell(form, slot, outcome.state);
      }
    }
    if (waiting().length) arm(failed ? AUTOSAVE_RETRY_MS : AUTOSAVE_DELAY_MS);
  };

  const flush = async (): Promise<void> => {
    disarm();
    // A change made after the running round took its copy still has to go.
    if (running) await running;
    if (paused || !waiting().length) return;
    if (!running) {
      disarm();
      running = round().finally(() => {
        running = null;
      });
    }
    await running;
  };

  return {
    changed: (form, payload, baseline) => {
      if (stopped) return;
      const slot: Slot<P> = slots.get(form) ?? { latest: payload, baseline, dirty: false, unsure: false, refused: null, conflict: false, told: null };
      slot.latest = payload;
      slots.set(form, slot);
      if (slot.conflict) return;
      const dirty = slot.unsure || !same(form, payload.answers, slot.baseline);
      if (!dirty && !slot.dirty) return; // redrawn, not changed
      slot.dirty = dirty;
      // While this form is being sent, the end of that decides whether the change still has to go.
      if (sending !== form) tell(form, slot, !dirty ? null : waits(form, slot) ? "waiting" : "refused");
      if (waits(form, slot)) {
        since ??= Date.now();
        arm(Math.min(AUTOSAVE_DELAY_MS, since + AUTOSAVE_MAX_WAIT_MS - Date.now()));
      } else if (!waiting().length) disarm();
    },
    flush,
    pause: async () => {
      paused = true;
      disarm();
      if (running) await running;
    },
    resume: () => {
      paused = stopped;
      if (waiting().length) arm(AUTOSAVE_DELAY_MS);
    },
    holds: (form, answers) => {
      const slot = slots.get(form);
      return !!slot && !slot.conflict && !slot.unsure && same(form, answers, slot.baseline);
    },
    latest: (form) => slots.get(form)?.latest ?? null,
    forget: (form) => {
      if (!slots.delete(form)) return;
      onState(form, null);
      if (!waiting().length) disarm();
    },
    reset: () => {
      disarm();
      slots = new Map();
      since = null;
      paused = stopped;
      return running ? givenUp(running) : Promise.resolve();
    },
    idle: () => !running && !waiting().length,
    stop: async () => {
      stopped = paused = true;
      disarm();
      if (running) await running;
    },
  };
}

/**
 * What a page puts on the list below. `errand`: what the user asked for there and is on its way, a submit say. It ends
 * with whether that went in, and `flush` and `stop` wait for it. `forget`: the page also writes nothing down any more,
 * not even how a running save ends. `handedOver`: another page has taken up what this one had, so a save that has not
 * left yet does not leave from here either.
 */
export type Saver = Pick<Autosave<string, never>, "flush" | "stop" | "idle"> & { errand: () => Promise<boolean> | null; forget: (handedOver?: boolean) => void };

// The savers at work, by user and case: the open page's, that of a page left with something still to send, and what is on
// its way outside the breast cases (onItsWay). Kept outside the pages, so that a case opened again waits for the page
// before it, and signing out for them all.
const savers = new Map<string, { saver: Saver }>();

/** How long a page that reads its case, or signing out, waits for a save on its way. */
const GIVE_UP_MS = 10_000;

async function givenUp(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work.catch(() => undefined), new Promise<void>((done) => (timer = setTimeout(done, GIVE_UP_MS)))]);
  clearTimeout(timer);
}

/**
 * A page opens a case: its saver is the one that sends from now on, and an earlier page's stops. What that one had
 * waiting is in the browser's copy, which the new page takes up. `ready`: nothing of it is on its way any more, so the
 * case can be read, and the copy is the new page's. `leave`: the page is closed; what is waiting goes now, and later if
 * it cannot.
 */
export function openCase(key: string, saver: Saver): { ready: Promise<void>; leave: () => void } {
  const earlier = savers.get(key)?.saver;
  const entry = { saver }; // one for each time a page is mounted, so an earlier `leave` does not strike out a later page
  savers.set(key, entry);
  return {
    ready: earlier && earlier !== saver ? givenUp(earlier.stop()).then(() => earlier.forget(true)) : Promise.resolve(),
    leave: () =>
      void saver.flush().then(() => {
        if (savers.get(key) === entry && saver.idle()) savers.delete(key);
      }),
  };
}

let errandsAsked = 0;
/**
 * Something the user asked for outside the breast cases, an oral review with its follow-up visits say. Signing out waits
 * for it as it does for a submit there. `work` ends with false when it did not go in.
 */
export function onItsWay(work: Promise<boolean>): void {
  let errand: Promise<boolean> | null = null;
  const key = `errand|${++errandsAsked}`;
  const ended = work
    .catch(() => false)
    .finally(() => {
      errand = null;
      savers.delete(key);
    });
  errand = ended;
  const done = async () => void (await ended);
  savers.set(key, { saver: { flush: done, stop: done, idle: () => !errand, errand: () => errand, forget: () => {} } });
}

/**
 * Before signing out asks about what is left: sends what is waiting in any case, and waits for what was asked for there.
 * "failed": that did not go in. "going": it is still on its way.
 */
export async function flushOpenForms(): Promise<"failed" | "going" | null> {
  const open = [...savers.values()].map(({ saver }) => saver);
  const errands = open.map((saver) => saver.errand());
  await givenUp(Promise.all(open.map((saver) => saver.flush())));
  if (open.some((saver) => saver.errand())) return "going";
  return (await Promise.all(errands)).includes(false) ? "failed" : null;
}

/** Signing out: nothing is sent from here on, nor written down in this browser. */
export function stopSavers(): void {
  for (const { saver } of savers.values()) saver.forget();
  savers.clear();
}
