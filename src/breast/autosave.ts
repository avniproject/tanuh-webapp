// Sends a clinician's unfinished form to Avni as a draft while she works, so a colleague at the same hospital can carry
// on with it. There is no Save draft button: this is the only thing that puts a draft in Avni. It knows nothing of
// React or of forms; the case page says how to save and what to show.
import type { Answers } from "@/forms/engine/answers";
import { sameAnswers } from "./drafts";

/** "conflict": someone else saved the form meanwhile. Nothing more is sent for it until the page is loaded again. */
export type SaveOutcome = "saved" | "failed" | "conflict";
export type AutosaveState = "waiting" | "saving" | "saved" | "failed" | "conflict";

export const AUTOSAVE_DELAY_MS = 20_000;
export const AUTOSAVE_RETRY_MS = 60_000;

interface Slot<P> {
  /** The form as it stands on screen. */
  latest: P;
  /** The answers Avni holds, as far as this page knows. */
  baseline: Answers;
  dirty: boolean;
  conflict: boolean;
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
  /** The page is read afresh: nothing here applies any more. */
  reset: () => void;
}

export function createAutosave<F extends string, P extends { answers: Answers }>(options: {
  save: (form: F, payload: P) => Promise<SaveOutcome>;
  onState: (form: F, state: AutosaveState) => void;
  delayMs?: number;
  retryMs?: number;
}): Autosave<F, P> {
  const { save, onState, delayMs = AUTOSAVE_DELAY_MS, retryMs = AUTOSAVE_RETRY_MS } = options;
  let slots = new Map<F, Slot<P>>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let paused = false;

  const disarm = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const arm = (ms: number) => {
    disarm();
    if (!paused) timer = setTimeout(() => void flush(), ms);
  };
  const waiting = () => [...slots].filter(([, s]) => s.dirty && !s.conflict);

  // One save at a time, each form once: a form changed again while it was being sent waits for the next round.
  const round = async () => {
    let failed = false;
    for (const [form, slot] of waiting()) {
      if (paused) break;
      if (slots.get(form) !== slot) continue; // reset while an earlier form was being sent
      const sent = slot.latest;
      onState(form, "saving");
      const outcome = await save(form, sent).catch((): SaveOutcome => "failed");
      if (slots.get(form) !== slot) continue; // reset while it was being sent
      if (outcome === "saved") {
        slot.baseline = sent.answers;
        slot.dirty = !sameAnswers(slot.latest.answers, sent.answers);
        onState(form, slot.dirty ? "waiting" : "saved");
      } else {
        slot.conflict = outcome === "conflict";
        failed ||= outcome === "failed";
        onState(form, outcome);
      }
    }
    if (waiting().length) arm(failed ? retryMs : delayMs);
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
      const known = slots.get(form);
      const slot: Slot<P> = known ?? { latest: payload, baseline, dirty: false, conflict: false };
      slot.latest = payload;
      slots.set(form, slot);
      if (slot.conflict) return;
      const dirty = !sameAnswers(payload.answers, slot.baseline);
      if (!dirty && !slot.dirty) return; // redrawn, not changed
      slot.dirty = dirty;
      if (dirty) {
        // While a send runs, its end decides whether this change still has to go.
        if (!running) onState(form, "waiting");
        arm(delayMs);
      } else if (!waiting().length) disarm();
    },
    flush,
    pause: async () => {
      paused = true;
      disarm();
      if (running) await running;
    },
    resume: () => {
      paused = false;
      if (waiting().length) arm(delayMs);
    },
    holds: (form, answers) => {
      const slot = slots.get(form);
      return !!slot && !slot.conflict && sameAnswers(answers, slot.baseline);
    },
    latest: (form) => slots.get(form)?.latest ?? null,
    reset: () => {
      disarm();
      slots = new Map();
      paused = false;
    },
  };
}

// The header's Sign out sits outside the case page. The open page leaves its flush here, so signing out can send what
// is waiting before it asks about anything left.
let openPage: (() => Promise<void>) | null = null;

export function registerOpenForms(flush: () => Promise<void>): () => void {
  openPage = flush;
  return () => {
    if (openPage === flush) openPage = null;
  };
}

/** Sends what the open case page has waiting. Gives up waiting after `ms`: the caller then sees what is still unsaved. */
export async function flushOpenForms(ms = 10_000): Promise<void> {
  if (!openPage) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([openPage().catch(() => undefined), new Promise<void>((done) => (timer = setTimeout(done, ms)))]);
  clearTimeout(timer);
}
