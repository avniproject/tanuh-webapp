// What only this browser holds of the signed-in user's work. Signing out deletes it, after asking (SignOutButton.tsx).
import { asideMarks, clearAsides } from "@/breast/asideStore";
import { CLINICIAN_FORMS, type ClinicianFormKey } from "@/breast/breastConcepts";
import { clearDrafts, keptDrafts, type Draft, type DraftScope } from "@/breast/drafts";
import { clearReviewDrafts, unsentReviews } from "@/forms/reviewDrafts";
import type { MeResponse } from "./authContext";
import { allocatedProgrammes, breastSubjectPath } from "./programmes";

export interface Unsent {
  /** The case and the form. */
  title: string;
  /** What saves it: "needs Update". */
  how: string;
  /** Where to do that. */
  path: string;
}

const title = (caseId: string | null | undefined, form: string): string => `${caseId ? `Case ${caseId}` : "A case"} · ${form}`;

function howToSave(form: ClinicianFormKey, copy: Draft): string {
  if (copy.update) return "needs Update";
  return form === "clinician" ? "needs its submit, once imaging results are recorded" : "is saved as a draft once it is open and Avni can be reached";
}

const scopeOf = (user: MeResponse): DraftScope => ({ orgId: user.organisationId, userUuid: user.userUUID ?? "" });

/** `local` keeps the breast forms by user (drafts.ts), `tab` the oral reviews begun in this tab (reviewDrafts.ts). */
export function unsentWork(local: Storage, tab: Storage, user: MeResponse): Unsent[] {
  const programmes = allocatedProgrammes(user);
  const listed = <T extends { caseId?: string | null }>(kept: Map<string, T>, how: (form: ClinicianFormKey, of: T) => string): Unsent[] =>
    [...kept].map(([mark, of]) => {
      const [screeningUuid, form] = mark.split("|") as [string, ClinicianFormKey];
      return { title: title(of.caseId, CLINICIAN_FORMS[form].title), how: how(form, of), path: breastSubjectPath(screeningUuid) };
    });
  const asides = asideMarks(local, scopeOf(user));
  // A form with answers set aside is named once. While its page stays open there is a copy too, which nothing sends any more.
  const copies = new Map([...keptDrafts(local, scopeOf(user))].filter(([mark]) => !asides.has(mark)));
  const breast = !programmes.includes("breast")
    ? []
    : [...listed(copies, howToSave), ...listed(asides, () => "has answers that were not saved; the case shows them")];
  const oral = !programmes.includes("oral")
    ? []
    : unsentReviews(tab).map(({ path, caseId }) => ({ title: title(caseId, "Oral review"), how: "needs its submit", path }));
  return [...breast, ...oral];
}

/**
 * Deletes the user's own breast forms, never a colleague's. A user who no longer has the breast programme could not save
 * them first, so theirs wait until the programme is back. The tab's oral reviews are not tied to a user, so they always go.
 */
export function forgetUnsentWork(local: Storage, tab: Storage, user: MeResponse): void {
  if (allocatedProgrammes(user).includes("breast")) {
    clearDrafts(local, scopeOf(user));
    clearAsides(local, scopeOf(user));
  }
  clearReviewDrafts(tab);
}
