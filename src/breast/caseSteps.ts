// Where a breast case stands, step by step: which step it opens on, which step cards show as done,
// and when a submitted form offers Update. Pure, so the page and its tests read the same rules.
import type { EncounterApiResponse } from "@/api/types";
import { CASE_OBS, CLINICIAN_FORM_KEYS, FORM_STATUS_OBS, type ClinicianFormKey } from "./breastConcepts";
import { savedStatus, type FormStatus } from "./breastList";
import { restorableDraft, type Draft } from "./drafts";
import { IMAGING_OBS, biopsyPending, biopsyWait, caseComplete, imagingRecorded, recallAdvised, type Observations } from "./imaging";

/** The case page's steps: the field worker's screening, then the three clinician forms. */
export type CaseStep = "responses" | ClinicianFormKey;
export type FormStatuses = Record<ClinicianFormKey, FormStatus>;
type SavedForms = Record<ClinicianFormKey, EncounterApiResponse | null>;

/** A form saved to Avni says itself whether it is a draft. Before the first save, a draft is what this browser holds. */
export function formStatuses(submitted: SavedForms, keptHere: (form: ClinicianFormKey) => boolean): FormStatuses {
  const of = (k: ClinicianFormKey): FormStatus => {
    const saved = submitted[k];
    if (saved) return savedStatus(saved, FORM_STATUS_OBS[k]);
    return keptHere(k) ? "draft" : "not_started";
  };
  return { assessment: of("assessment"), imaging: of("imaging"), clinician: of("clinician") };
}

/**
 * The first form with changes kept in this browser that Avni does not have, a submitted form's
 * included. Marking the case complete would close it without them.
 */
export function unsavedFormOf(submitted: SavedForms, copyOf: (form: ClinicianFormKey) => Draft | null): ClinicianFormKey | null {
  return CLINICIAN_FORM_KEYS.find((k) => restorableDraft(copyOf(k), submitted[k]?.audit?.["Last modified at"]) !== null) ?? null;
}

/**
 * The step a case opens on: where its work stands (workbook row 25). A form left part-done opens
 * first, then the first form still to submit. Imaging & reports stays open until its results are in;
 * after the clinician review, it is opened again only for a pending biopsy, whose status and result are
 * recorded there. A case nobody has worked on opens at the screening, which the clinician reads first.
 */
export function openingStep(statuses: FormStatuses, imaging: Observations, review: Observations, unsaved: ClinicianFormKey | null): CaseStep {
  const partDone = CLINICIAN_FORM_KEYS.find((k) => statuses[k] === "draft" || k === unsaved);
  if (partDone) return partDone;
  if (CLINICIAN_FORM_KEYS.every((k) => statuses[k] === "not_started")) return "responses";
  if (statuses.assessment !== "submitted") return "assessment";
  if (statuses.imaging !== "submitted" || !imagingRecorded(imaging)) return "imaging";
  if (statuses.clinician !== "submitted") return "clinician";
  return biopsyPending(imaging, review) ? "imaging" : "clinician";
}

/**
 * Whether a step card shows as done (workbook row 26). The screening was finished on the phone. A
 * form is done once submitted; Imaging & reports only once nothing more is awaited on it, and the
 * clinician review only while it asks for no recall.
 */
export function stepDone(step: CaseStep, statuses: FormStatuses, imaging: Observations, review: Observations): boolean {
  if (step === "responses") return true;
  if (statuses[step] !== "submitted") return false;
  if (step === "imaging") return imagingRecorded(imaging) && !biopsyPending(imaging, review);
  return step !== "clinician" || !recallAdvised(review);
}

/**
 * What the case page says above the steps about a biopsy, a recall, or a case that was marked complete and is
 * open again: why it is open, and what ends it where the forms do not say so themselves.
 */
export function caseNotes(imaging: Observations, review: Observations): string[] {
  const notes: string[] = [];
  const wait = biopsyWait(imaging, review);
  const recall = recallAdvised(review);
  if (review[CASE_OBS.completedOn] && !caseComplete(imaging, review)) {
    notes.push(
      wait
        ? "This case was marked complete. It is open again because a biopsy is pending."
        : recall
          ? "This case was marked complete. It is open again because the final diagnosis advises a recall."
          : "This case was marked complete and has been opened again since. Check that the final diagnosis still holds, then mark it complete.",
    );
  }
  if (wait === "advised_in_review") {
    const [stands, ask] = imaging[IMAGING_OBS.biopsyStatus] ? ["says “Not advised”", "Correct the status"] : ["is not recorded", "Record it"];
    notes.push(`The final diagnosis advises a biopsy, but Biopsy status in Imaging & reports ${stands}. ${ask} there. The case stays open until a biopsy result is recorded.`);
  }
  if (recall) notes.push("The final diagnosis advises a recall. The case stays open until the final diagnosis is changed.");
  return notes;
}

/** A submitted form offers Update only once an answer differs from what was submitted (workbook row 27). */
export const submitShown = (status: FormStatus, changed: boolean): boolean => status !== "submitted" || changed;
