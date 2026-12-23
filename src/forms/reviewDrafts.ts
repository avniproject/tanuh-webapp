// A review's unsent answers are kept in sessionStorage per case, so they survive a refresh (ReviewForm). They are not
// tied to who is signed in, and sessionStorage survives the reload sign-out does, so sign-out clears them all (FW11),
// after asking about those with something filled in. They go as well when the tab passes to another user without one.
// Kept apart from ReviewForm.tsx, which may export only components.
import { oralCasePath, oralReviewPath } from "@/auth/programmes";
import { QUALITY_VALUES } from "@/constants/tanuhConcepts";
import type { FormState } from "./reviewPhotos";

const PREFIX = "review-form:";
const CASE_PREFIX = `${PREFIX}case:`;
const OWNER = "review-drafts-of";

export function reviewDraftKey(page: { encounterUuid?: string; screeningUuid?: string }): string {
  return page.screeningUuid ? `${CASE_PREFIX}${page.screeningUuid}` : `${PREFIX}${page.encounterUuid}`;
}

/**
 * The answers as they are kept: with the case they are about beside them, so that signing out can name it. `givenBack`:
 * the case went back to the queue, and cannot be submitted before its writer takes it again.
 */
type Kept = FormState & { caseId?: string | null; givenBack?: true };

export function keepReviewDraft(storage: Pick<Storage, "setItem">, key: string, form: FormState, caseId: string | null | undefined): void {
  try {
    const kept: Kept = { ...form, caseId };
    storage.setItem(key, JSON.stringify(kept));
  } catch {
    // Storage may be disabled (incognito quota) or full: degrade silently.
  }
}

function read(storage: Pick<Storage, "getItem">, key: string): Kept | null {
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as Kept) : null;
  } catch {
    return null;
  }
}

export function loadReviewDraft(storage: Pick<Storage, "getItem">, key: string): FormState | null {
  const kept = read(storage, key);
  if (!kept) return null;
  delete kept.caseId;
  delete kept.givenBack;
  return kept;
}

/** The case was released: signing out does not ask about its answers until they are kept anew. They stay for whoever wrote them. */
export function reviewGivenBack(storage: Pick<Storage, "getItem" | "setItem">, key: string): void {
  const kept = read(storage, key);
  if (!kept) return;
  try {
    storage.setItem(key, JSON.stringify({ ...kept, givenBack: true } satisfies Kept));
  } catch {
    // Storage full: signing out asks about it, as it did before.
  }
}

function keysOf(storage: Pick<Storage, "key" | "length">): string[] {
  try {
    return Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => !!k?.startsWith(PREFIX));
  } catch {
    return []; // storage blocked: there is nothing it could have kept
  }
}

const started = (form: FormState): boolean =>
  Object.values(form.photoVerdicts ?? {}).some(Boolean) ||
  Object.values(form.photoQuality ?? {}).includes(QUALITY_VALUES.no) ||
  form.highestRiskSlot != null ||
  !!form.provisionalDiagnosis ||
  !!form.notes?.trim();

/** The reviews begun in this tab that can still be submitted: the page of each, and its case. */
export function unsentReviews(storage: Pick<Storage, "key" | "length" | "getItem">): Array<{ path: string; caseId: string | null }> {
  return keysOf(storage).flatMap((key) => {
    const kept = read(storage, key);
    if (!kept || kept.givenBack || !started(kept)) return [];
    const path = key.startsWith(CASE_PREFIX) ? oralCasePath(key.slice(CASE_PREFIX.length)) : oralReviewPath(key.slice(PREFIX.length));
    return [{ path, caseId: kept.caseId ?? null }];
  });
}

export function clearReviewDrafts(storage: Pick<Storage, "key" | "length" | "removeItem">): void {
  try {
    keysOf(storage).forEach((k) => storage.removeItem(k));
  } catch {
    // storage blocked: there is nothing it could have kept.
  }
}

/** The tab is this user's from now on. What somebody else began in it is not theirs to see, or to submit. */
export function ownReviewDrafts(storage: Pick<Storage, "key" | "length" | "getItem" | "setItem" | "removeItem">, userUuid: string): void {
  try {
    const before = storage.getItem(OWNER);
    if (before && before !== userUuid) clearReviewDrafts(storage);
    storage.setItem(OWNER, userUuid);
  } catch {
    // storage blocked or full
  }
}
