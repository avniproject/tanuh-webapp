// Where the answers that somebody else's save kept out of Avni wait in this browser (aside.ts). Apart from what shows
// them, which needs the form rules and their libraries: the list and the sign-out question read only what is here.
import type { EncounterApiResponse } from "@/api/types";
import { isBlank, type AnswerValue } from "@/forms/engine/answers";
import { begunBy, type ClinicianFormKey } from "./breastConcepts";
import { draftMark, keysWith, scopedKey, type Draft, type DraftScope } from "./drafts";

const PREFIX = "breast-aside|";

export interface Aside {
  /** By question, null for an answer that was cleared. */
  answers: Record<string, AnswerValue | null>;
  /** They come from a copy that did not note which ones the user had changed, so a colleague's can be among them. */
  mixed?: true;
  /**
   * What else was on the form when it was discarded or deleted, or another one had taken its place: answers Avni had,
   * whoever gave them, so none of this is called the user's. Never empty. A question can have files here and the user's
   * own above.
   */
  rest?: Record<string, AnswerValue>;
  /**
   * Who has begun the form again since, "" when Avni does not say. The rest is there to be read only then: they may have
   * thrown it away. Not set while the form is gone, or when the user has begun it again after these were set aside. The
   * user's own login here is another window's, or another person's.
   */
  anew?: string;
  /** When the user last changed them. */
  savedAt: string;
  /** Which case it is, so that signing out can name it. */
  caseId?: string | null;
  /** Who had saved the form before they were sent: a username, "" when Avni does not say, null when the form was gone. */
  by?: string | null;
}

/** What is set aside of a case, by form. */
export type Asides = Partial<Record<ClinicianFormKey, Aside>>;

export const restOf = (part: Aside["answers"]): Aside["rest"] => (Object.keys(part).length ? (part as Aside["rest"]) : undefined);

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

/** The files of an answer, by their links: only an answer of files has any. */
export const links = (value: AnswerValue | null | undefined): string[] =>
  Array.isArray(value) && (value as unknown[]).every((v) => typeof v === "string" && /^https?:/.test(v)) ? (value as string[]) : [];
const together = (...answers: Array<AnswerValue | null | undefined>): string[] => [...new Set(answers.flatMap(links))];
const filesOf = (aside: Aside | null, question: string): string[] => together(aside?.answers[question], aside?.rest?.[question]);

/** Of files, that all of them are there: more can be (setAside). */
const holds = (some: Aside["answers"], question: string, value: AnswerValue | null): boolean => {
  const files = links(some[question]);
  return files.length ? links(value).every((link) => files.includes(link)) : question in some && JSON.stringify(some[question]) === JSON.stringify(value);
};

const given = (copy: Draft): string[] => Object.keys(copy.answers).filter((q) => !isBlank(copy.answers[q]));
const valuesOf = (copy: Draft, questions: string[]): Aside["answers"] => Object.fromEntries(questions.map((q) => [q, copy.answers[q] ?? null]));
/** What was changed in a copy, null for an answer that was cleared. One kept before that was recorded may have changed all it has. */
const changesIn = (copy: Draft): Aside["answers"] => valuesOf(copy, copy.changed ?? given(copy));

/** Whether a copy changes nothing but what is set aside already, as that of a page whose form somebody else has saved: nothing sends that one any more. */
export function isApart(copy: Draft, aside: Aside | undefined): boolean {
  const changes = Object.entries(changesIn(copy));
  return !!aside && changes.length > 0 && changes.every(([q, value]) => holds(links(value).length ? { [q]: filesOf(aside, q) } : aside.answers, q, value));
}

/**
 * Sets aside what a copy changed, over anything set aside before it, and returns all of it: an answer takes the place of
 * the earlier one, files join those there. `instead`: the form as Avni holds it now, null when there is none. When the
 * copy's own is gone, what else the copy had is only here too, and is kept apart from what was changed: most of it may be
 * a colleague's, and thrown away as another woman's. So are the files the form had, also where the user added others.
 * `just`: the one question that was answered again since these were last set aside, and its answer then. One that the
 * copy does not change any more was taken back, and of files those that are not in it now were.
 */
export function setAside(
  ...[storage, scope, screeningUuid, form, copy, instead, just]: [...At, copy: Draft, instead: EncounterApiResponse | null, just?: { question: string; before: AnswerValue | undefined }]
): Aside {
  const before = loadAside(storage, scope, screeningUuid, form);
  const changed = changesIn(copy);
  const gone = !instead || (!!copy.visit && instead.ID !== copy.visit);
  // Set aside already, when the save was refused: who had saved the form was known then, and may not be Avni's last word now.
  if (before && !gone && !just && Object.entries(changed).every(([q, value]) => holds(before.answers, q, value))) return before;
  const answers = { ...before?.answers };
  const takenOff = just ? links(just.before).filter((link) => !links(copy.answers[just.question]).includes(link)) : [];
  for (const q of new Set([...Object.keys(changed), ...(just ? [just.question] : [])])) {
    const others = [...takenOff, ...(gone ? links(copy.had?.[q]) : [])];
    const files = together(answers[q], changed[q]).filter((link) => !others.includes(link));
    if (files.length) answers[q] = files;
    else if (q in changed && !links(changed[q]).length) answers[q] = changed[q];
    else delete answers[q];
  }
  const rest = Object.entries({ ...before?.rest, ...(gone && valuesOf(copy, given(copy))) }).flatMap(([q, value]): Array<[string, AnswerValue | null]> => {
    if (!links(value).length) return q in answers ? [] : [[q, value]];
    const files = together(before?.rest?.[q], value).filter((link) => ![...takenOff, ...links(answers[q])].includes(link));
    return files.length ? [[q, files]] : [];
  });
  const aside: Aside = {
    answers,
    mixed: !copy.changed || before?.mixed ? true : undefined,
    rest: restOf(Object.fromEntries(rest)),
    savedAt: copy.savedAt,
    caseId: copy.caseId,
    by: gone ? null : (instead.audit?.["Last modified by"] ?? ""),
    anew: gone ? begunBy(instead) ?? (instead ? "" : undefined) : before?.anew,
  };
  saveAside(storage, scope, screeningUuid, form, aside);
  return aside;
}

/**
 * A page has made `to` of the answers it lists, `from`; null when none of them wait any more. Only those that are still
 * the ones it lists change here: another window of the same user, or this page, may have set aside others since.
 */
export function updateAside(...[storage, scope, screeningUuid, form, from, to]: [...At, from: Aside, to: Aside | null]): void {
  const stored = loadAside(storage, scope, screeningUuid, form);
  if (!stored) return;
  const now = (part: "answers" | "rest") => {
    const [had, listed, left] = [stored, from, to].map((aside): Aside["answers"] => ({ ...aside?.[part] }));
    return Object.fromEntries(
      Object.entries(had).flatMap(([q, value]): Array<[string, AnswerValue | null]> => {
        if (holds(listed, q, value)) return q in left ? [[q, left[q]]] : [];
        // Files join those set aside before. The ones that this page lists no more go all the same.
        const waiting = links(value).filter((link) => filesOf(to, q).includes(link) || !filesOf(from, q).includes(link));
        if (waiting.length) return [[q, waiting]];
        return links(value).length ? [] : [[q, value]];
      }),
    );
  };
  saveAside(storage, scope, screeningUuid, form, { ...stored, answers: now("answers"), rest: restOf(now("rest")), anew: to?.anew });
}

export function saveAside(...[storage, scope, screeningUuid, form, aside]: [...At, aside: Aside]): void {
  if (!aside.rest && !Object.keys(aside.answers).length) return dropAside(storage, scope, screeningUuid, form);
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

/** What waits here for this user, by mark (drafts.ts, draftMark). A list that is only there to be read is not among it. */
export function asideMarks(storage: Storage, scope: DraftScope): Map<string, Aside> {
  const prefix = scopedKey(PREFIX, scope);
  try {
    return new Map(
      keysWith(storage, prefix).flatMap((key) => {
        const aside = read(storage, key);
        const waits = aside && (aside.anew === undefined || Object.keys(aside.answers).length > 0);
        return waits ? [[key.slice(prefix.length), aside] as const] : [];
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
