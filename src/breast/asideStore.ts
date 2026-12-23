// Where the answers that somebody else's save kept out of Avni wait in this browser (aside.ts). Apart from what shows
// them, which needs the form rules and their libraries: the list and the sign-out question read only what is here.
import type { EncounterApiResponse } from "@/api/types";
import { isBlank, type AnswerValue } from "@/forms/engine/answers";
import type { ClinicianFormKey } from "./breastConcepts";
import { draftMark, keysWith, scopedKey, type Draft, type DraftScope } from "./drafts";

const PREFIX = "breast-aside|";

export interface Aside {
  /** By question, null for an answer that was cleared. */
  answers: Record<string, AnswerValue | null>;
  /** When the user last changed them. */
  savedAt: string;
  /** Which case it is, so that signing out can name it. */
  caseId?: string | null;
  /** Who had saved the form before they were sent: a username, "" when Avni does not say, null when the form was gone. */
  by?: string | null;
}

/** What is set aside of a case, by form. */
export type Asides = Partial<Record<ClinicianFormKey, Aside>>;

type At = [storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey];
const keyOf = (scope: DraftScope, screeningUuid: string, form: ClinicianFormKey): string => scopedKey(PREFIX, scope, draftMark(screeningUuid, form));

function read(storage: Storage, key: string): Aside | null {
  try {
    const raw = storage.getItem(key);
    const aside = raw ? (JSON.parse(raw) as Aside) : null;
    return aside && typeof aside.answers === "object" && aside.answers ? aside : null;
  } catch {
    return null;
  }
}

export const loadAside = (...[storage, scope, screeningUuid, form]: At): Aside | null => read(storage, keyOf(scope, screeningUuid, form));

/**
 * Sets aside what a copy changed, over anything set aside before it, and returns all of it. `instead`: the form as Avni
 * holds it now, null when it is gone. The visit a copy was begun on may not be the case's form any more, a discarded
 * draft say: then the answers it had from Avni are only here too, and go in where nothing was set aside before.
 * `takenBack`: the questions whose answer was set aside before and is no more.
 */
export function setAside(...[storage, scope, screeningUuid, form, copy, instead, takenBack = []]: [...At, copy: Draft, instead: EncounterApiResponse | null, takenBack?: string[]]): Aside {
  const lost = !!copy.basedOn && (!instead || (!!copy.visit && copy.visit !== instead.ID));
  const given = Object.keys(copy.answers).filter((q) => !isBlank(copy.answers[q]));
  const of = (questions: string[]) => Object.fromEntries(questions.map((q) => [q, copy.answers[q] ?? null]));
  const before = { ...loadAside(storage, scope, screeningUuid, form)?.answers };
  takenBack.forEach((q) => delete before[q]);
  const aside: Aside = {
    answers: { ...(lost ? of(given) : {}), ...before, ...of(copy.changed ?? given) },
    savedAt: copy.savedAt,
    caseId: copy.caseId,
    by: instead && (instead.audit?.["Last modified by"] ?? ""),
  };
  saveAside(storage, scope, screeningUuid, form, aside);
  return aside;
}

export function saveAside(...[storage, scope, screeningUuid, form, aside]: [...At, aside: Aside]): void {
  try {
    storage.setItem(keyOf(scope, screeningUuid, form), JSON.stringify(aside));
  } catch {
    // Storage full or switched off: the page shows them all the same, for as long as it is open.
  }
}

export function dropAside(...[storage, scope, screeningUuid, form]: At): void {
  try {
    storage.removeItem(keyOf(scope, screeningUuid, form));
  } catch {
    // nothing to remove
  }
}

/** What this user has set aside here, by mark (drafts.ts, draftMark). */
export function asideMarks(storage: Storage, scope: DraftScope): Map<string, Aside> {
  const prefix = scopedKey(PREFIX, scope);
  try {
    return new Map(
      keysWith(storage, prefix).flatMap((key) => {
        const aside = read(storage, key);
        return aside ? [[key.slice(prefix.length), aside] as const] : [];
      }),
    );
  } catch {
    return new Map();
  }
}

export function clearAsides(storage: Storage, scope: DraftScope): void {
  try {
    keysWith(storage, scopedKey(PREFIX, scope)).forEach((k) => storage.removeItem(k));
  } catch {
    // nothing to clear
  }
}
