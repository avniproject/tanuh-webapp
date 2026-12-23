// The copy of a clinician's changes this browser keeps until Avni has them. A form never submitted is
// sent to Avni as a draft while she works (autosave.ts), and the copy goes once it is there; changes to
// a submitted form stay here until Update. A copy is scoped to the organisation and the clinician.
// Signing out drops her own copies, after a warning, and leaves another clinician's alone.
// Closing the browser or a session running out does not drop them: the same clinician signing in
// again finds them, and so would anyone else using that browser profile with that login.
import type { CachedEncounter } from "@/api/encounters";
import type { EncounterApiResponse } from "@/api/types";
import type { Answers } from "@/forms/engine/answers";
import { isBlank, sameAnswer } from "@/forms/engine/answers";
import type { ClinicianFormKey } from "./breastConcepts";
import { sameObservations, type Sent } from "./lostReply";
import { versionOf } from "./version";

const PREFIX = "breast-draft|";

/** The key a draft is listed under: the screening it belongs to and the form. */
export const draftMark = (screeningUuid: string, form: ClinicianFormKey): string => `${screeningUuid}|${form}`;

export interface DraftScope {
  orgId: number | undefined;
  userUuid: string;
}

export interface Draft {
  answers: Answers;
  savedAt: string;
  /** The saved version of the form this copy was begun from (version.ts), or null for a form never saved. Undefined in copies kept before this was recorded. */
  basedOn?: string | null;
  /** The visit that version is of. Not in copies kept before this was recorded. */
  visit?: string;
  /** What was sent last and got no answer: Avni may hold it (lostReply.ts). */
  sent?: Sent;
  /** Which case it is, and whether the form was submitted before, so that signing out can name it. Not in copies kept before this was recorded. */
  caseId?: string | null;
  update?: boolean;
  /** The questions whose answers were changed from the saved version: what is set aside if somebody else saves the form first (aside.ts). */
  changed?: string[];
  /** The files that were on that version, by question: once that form is gone, they are not the user's. */
  had?: Answers;
}

export type About = Pick<Draft, "visit" | "caseId" | "update" | "changed" | "had">;

/** The questions two sets of answers differ in: key order, and empty against missing, do not count. */
export const changedAnswers = (a: Answers, b: Answers): string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((key) => !sameAnswer(a[key], b[key]));

export const sameAnswers = (a: Answers, b: Answers): boolean => changedAnswers(a, b).length === 0;

/**
 * The browser copy to show in place of the saved form, or null. A copy of a form never saved is
 * always shown. A copy of a saved form is shown only when nobody has saved the form since the copy
 * was begun: it holds this browser's latest changes and nothing newer exists. No clock is compared,
 * so a computer with the wrong time cannot put an old copy over a colleague's save.
 */
export function restorableDraft(kept: Draft | null, saved: CachedEncounter | null | undefined): Draft | null {
  if (!kept) return null;
  // No saved form: a copy begun on none is shown; one begun on a saved form that is now gone is not.
  if (!saved) return kept.basedOn ? null : kept;
  // The build of 21 Dec 2026 marked every copy with the time of the last save, a review's too.
  const versions = [versionOf(saved), saved.audit?.["Last modified at"]];
  return kept.basedOn && versions.includes(kept.basedOn) ? kept : null;
}

/** A key of this user's under a prefix, or with no mark what all of them start with. */
export const scopedKey = (prefix: string, scope: DraftScope, mark = ""): string => `${prefix}${scope.orgId ?? "org"}|${scope.userUuid}|${mark}`;
const scopePrefix = (scope: DraftScope): string => scopedKey(PREFIX, scope);
const key = (scope: DraftScope, screeningUuid: string, form: ClinicianFormKey): string =>
  `${scopePrefix(scope)}${draftMark(screeningUuid, form)}`;

function hasAnswer(answers: Answers): boolean {
  return Object.values(answers).some((v) => {
    if (Array.isArray(v) && v.length && typeof v[0] === "object") {
      return (v as Array<Record<string, unknown>>).some((row) => Object.values(row).some((f) => !isBlank(f)));
    }
    return !isBlank(v);
  });
}

export function saveDraft(
  storage: Storage,
  scope: DraftScope,
  screeningUuid: string,
  form: ClinicianFormKey,
  answers: Answers,
  basedOn: string | null = null,
  about: About = {},
): boolean {
  const k = key(scope, screeningUuid, form);
  // What is out without an answer is remembered for as long as the copy stands on the same version of the form.
  const kept = readDraft(storage, k);
  const sent = kept?.basedOn === basedOn ? kept.sent : undefined;
  return write(storage, k, { answers, savedAt: new Date().toISOString(), basedOn, sent, ...about });
}

/** Whether the copy was kept. One that says nothing is not: it has no answer, takes none off the saved form, and nothing of it is on its way. */
function write(storage: Storage, k: string, draft: Draft): boolean {
  try {
    if (!hasAnswer(draft.answers) && !draft.changed?.length && !draft.sent) {
      storage.removeItem(k);
      return false;
    }
    storage.setItem(k, JSON.stringify(draft));
    return true;
  } catch {
    // Storage full or switched off: the form still works, it just is not kept across a reload.
    return false;
  }
}

/** Notes on the copy what is being sent, or with null that its answer has come. `basedOn`: the version of the form it builds on. */
export function markSent(
  storage: Storage,
  scope: DraftScope,
  screeningUuid: string,
  form: ClinicianFormKey,
  basedOn: string | null,
  sent: Sent | null,
  about: About = {},
): void {
  const k = key(scope, screeningUuid, form);
  const kept = readDraft(storage, k);
  const copy = kept?.basedOn === basedOn ? kept : null;
  if (sent) write(storage, k, { ...(copy ?? { answers: sent.answers, savedAt: new Date().toISOString(), basedOn, ...about }), sent });
  else if (copy?.sent) write(storage, k, { ...copy, sent: undefined });
}

/** On reading the form: when Avni holds what was sent, the copy goes on from that version, as if the answer had come. */
export function settleSent(storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey, saved: EncounterApiResponse | null): void {
  const k = key(scope, screeningUuid, form);
  const kept = readDraft(storage, k);
  const version = versionOf(saved);
  if (!kept?.sent || version === kept.basedOn || !sameObservations(saved?.observations ?? {}, kept.sent.observations)) return;
  write(storage, k, { ...kept, basedOn: version, visit: saved?.ID, sent: undefined });
}

export const loadDraft = (storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey): Draft | null =>
  readDraft(storage, key(scope, screeningUuid, form));

function readDraft(storage: Storage, k: string): Draft | null {
  try {
    const raw = storage.getItem(k);
    if (!raw) return null;
    const draft = JSON.parse(raw) as Draft;
    return draft && typeof draft.answers === "object" && draft.answers ? draft : null;
  } catch {
    return null;
  }
}

export function deleteDraft(storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey): void {
  try {
    storage.removeItem(key(scope, screeningUuid, form));
  } catch {
    // nothing to remove
  }
}

export function keysWith(storage: Storage, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (k && k.startsWith(prefix)) keys.push(k);
  }
  return keys;
}

/** The drafts this clinician has here, as `<screening uuid>|<form>` marks. */
export function draftMarks(storage: Storage, scope: DraftScope): Set<string> {
  const prefix = scopePrefix(scope);
  try {
    return new Set(keysWith(storage, prefix).map((k) => k.slice(prefix.length)));
  } catch {
    return new Set();
  }
}

/** The same drafts by mark, for the worklist: whether one still counts depends on the save it was begun from (restorableDraft). */
export function keptDrafts(storage: Storage, scope: DraftScope): Map<string, Draft> {
  const kept = new Map<string, Draft>();
  for (const mark of draftMarks(storage, scope)) {
    const draft = readDraft(storage, scopePrefix(scope) + mark);
    if (draft) kept.set(mark, draft);
  }
  return kept;
}

/** This clinician's copies in this browser: called on sign-out. Another clinician's wait for her next sign-in. */
export function clearDrafts(storage: Storage, scope: DraftScope): void {
  try {
    keysWith(storage, scopePrefix(scope)).forEach((k) => storage.removeItem(k));
  } catch {
    // nothing to clear
  }
}
