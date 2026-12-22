// The copy of a clinician's changes this browser keeps until Avni has them. A form never submitted is
// sent to Avni as a draft while she works (autosave.ts), and the copy goes once it is there; changes to
// a submitted form stay here until Update. A copy is scoped to the organisation and the clinician.
// Signing out drops her own copies, after a warning, and leaves another clinician's alone.
// Closing the browser or a session running out does not drop them: the same clinician signing in
// again finds them, and so would anyone else using that browser profile with that login.
import type { Answers } from "@/forms/engine/answers";
import { isBlank } from "@/forms/engine/answers";
import type { ClinicianFormKey } from "./breastConcepts";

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
  /**
   * When the form was last saved to Avni as this copy was begun (its "Last modified at"), or null for
   * a form never saved. Undefined in copies kept before this was recorded.
   */
  basedOn?: string | null;
}

const blankAnswer = (v: unknown): boolean => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

/** Whether two sets of answers say the same thing: key order, and empty against missing, do not count. */
export function sameAnswers(a: Answers, b: Answers): boolean {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = blankAnswer(a[key]) ? null : a[key];
    const y = blankAnswer(b[key]) ? null : b[key];
    if (JSON.stringify(x) !== JSON.stringify(y)) return false;
  }
  return true;
}

/**
 * The browser copy to show in place of the saved form, or null. A copy of a form never saved is
 * always shown. A copy of a saved form is shown only when nobody has saved the form since the copy
 * was begun: it holds this browser's latest changes and nothing newer exists. No clock is compared,
 * so a computer with the wrong time cannot put an old copy over a colleague's save.
 */
export function restorableDraft(kept: Draft | null, savedLastModified: string | null | undefined): Draft | null {
  if (!kept) return null;
  // No saved form: a copy begun on none is shown; one begun on a saved form that is now gone is not.
  if (!savedLastModified) return kept.basedOn ? null : kept;
  return kept.basedOn === savedLastModified ? kept : null;
}

const scopePrefix = (scope: DraftScope): string => `${PREFIX}${scope.orgId ?? "org"}|${scope.userUuid}|`;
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
): boolean {
  const k = key(scope, screeningUuid, form);
  try {
    if (!hasAnswer(answers)) {
      storage.removeItem(k);
      return false;
    }
    const draft: Draft = { answers, savedAt: new Date().toISOString(), basedOn };
    storage.setItem(k, JSON.stringify(draft));
    return true;
  } catch {
    // Storage full or switched off: the form still works, it just is not kept across a reload.
    return false;
  }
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

/**
 * Moves a copy on to the form's next saved version when the app itself changed the visit and not its answers: opening
 * a completed case again writes on the clinician review, and unsent changes to that review must not read as old ones.
 */
export function rebaseDraft(storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey, from: string, to: string): void {
  const kept = loadDraft(storage, scope, screeningUuid, form);
  if (kept?.basedOn !== from) return;
  try {
    storage.setItem(key(scope, screeningUuid, form), JSON.stringify({ ...kept, basedOn: to }));
  } catch {
    // Storage switched off since: the copy stays on the version it was begun from.
  }
}

export function deleteDraft(storage: Storage, scope: DraftScope, screeningUuid: string, form: ClinicianFormKey): void {
  try {
    storage.removeItem(key(scope, screeningUuid, form));
  } catch {
    // nothing to remove
  }
}

function keysWith(storage: Storage, prefix: string): string[] {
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
