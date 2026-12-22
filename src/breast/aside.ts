// A user's answers that did not reach Avni because somebody else saved the form first. When the case is opened they are
// taken out of this browser's copy, which the next change to the form would write over (copies.ts), and kept apart. The
// page shows them beside what is saved until the user puts them back into the form or dismisses them.
import { format } from "date-fns";
import type { EncounterApiResponse } from "@/api/types";
import { isBlank, type Answers, type AnswerValue } from "@/forms/engine/answers";
import { allElements, isReadOnly, type ElementDef } from "@/forms/engine/formDef";
import { answerText } from "@/forms/readonly/answered";
import { CLINICIAN_FORMS, type ClinicianFormKey } from "./breastConcepts";
import { draftMark, keysWith, scopedKey, type Draft, type DraftScope } from "./drafts";
import { savedView, type WomanCase } from "./womanCase";

const PREFIX = "breast-aside|";

export interface Aside {
  /** By question, null for an answer that was cleared. */
  answers: Record<string, AnswerValue | null>;
  /** When the user last changed them. */
  savedAt: string;
  /** Which case it is, so that signing out can name it. */
  caseId?: string | null;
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

/** Sets aside what a copy changed, over anything set aside before it, and returns all of it. */
export function setAside(...[storage, scope, screeningUuid, form, copy]: [...At, copy: Draft]): Aside {
  const changed = copy.changed ?? Object.keys(copy.answers).filter((q) => !isBlank(copy.answers[q]));
  const aside: Aside = {
    answers: { ...loadAside(storage, scope, screeningUuid, form)?.answers, ...Object.fromEntries(changed.map((q) => [q, copy.answers[q] ?? null])) },
    savedAt: copy.savedAt,
    caseId: copy.caseId,
  };
  try {
    storage.setItem(keyOf(scope, screeningUuid, form), JSON.stringify(aside));
  } catch {
    // Storage full or switched off: the page shows them all the same, for as long as it is open.
  }
  return aside;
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

export interface AsideRow {
  element: ElementDef;
  /** In words, "" for none. */
  mine: string;
  saved: string;
}

const files = (value: AnswerValue | null | undefined): string[] => (Array.isArray(value) ? (value as string[]) : []);

/** The questions where these answers differ from what Avni holds now. Of files, only those that are not on the form count. */
export function asideRows(woman: WomanCase, form: ClinicianFormKey, { answers }: Aside): AsideRow[] {
  const saved = savedView(woman, form)?.kept ?? {};
  const words = (e: ElementDef, value: AnswerValue | null | undefined): string =>
    (e.concept.dataType === "Location" && woman.placesOf(e).find((p) => p.uuid === value)?.name) || answerText(woman.forms[form], e, value ?? undefined);
  return allElements(woman.forms[form])
    .filter((e) => !isReadOnly(e) && e.concept.uuid in answers)
    .flatMap((e) => {
      const [mine, now] = [answers[e.concept.uuid], saved[e.concept.uuid]];
      if (e.concept.dataType === "File") {
        const missing = files(mine).filter((link) => !files(now).includes(link)).length;
        return missing ? [{ element: e, mine: `${missing} file${missing === 1 ? "" : "s"} not attached`, saved: words(e, now) }] : [];
      }
      const row = { element: e, mine: words(e, mine), saved: words(e, now) };
      return row.mine === row.saved ? [] : [row];
    });
}

/** A form's answers with those set aside put back. A file joins the ones there now; any other answer takes the place of the one there now. */
export function withAside(woman: WomanCase, form: ClinicianFormKey, now: Answers, aside: Aside): Answers {
  const next = { ...now };
  for (const { element } of asideRows(woman, form, aside)) {
    const { uuid, dataType } = element.concept;
    const mine = aside.answers[uuid];
    next[uuid] = dataType === "File" ? [...new Set([...files(now[uuid]), ...files(mine)])] : (mine ?? undefined);
  }
  return next;
}

/** What is said above them. `saved`: the form as Avni holds it now, null when it is gone; `me`: the signed-in username. */
export function asideNote(form: ClinicianFormKey, { savedAt }: Aside, saved: EncounterApiResponse | null, me: string): string {
  const by = saved?.audit?.["Last modified by"];
  const why = !saved
    ? "the form was removed from Avni"
    : by === me
      ? "the form was saved under your own login, in another window or on another computer,"
      : `${by || "someone else"} saved the form`;
  return `Your answers to ${CLINICIAN_FORMS[form].title} of ${format(new Date(savedAt), "d MMM yyyy, HH:mm")} were not saved, because ${why} before they were sent. These differ from what is saved now:`;
}
