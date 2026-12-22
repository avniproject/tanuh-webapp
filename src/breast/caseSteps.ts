// Where a breast case stands, step by step: which step it opens on, which step cards show as done, what the page
// says above them, and when a submitted form offers Update. Pure, so the page and its tests read the same rules.
import type { EncounterApiResponse } from "@/api/types";
import { CASE_OBS, CLINICIAN_FORM_KEYS, FORM_STATUS_OBS, type ClinicianFormKey } from "./breastConcepts";
import { savedStatus, type EarlierCase, type FormStatus } from "./breastList";
import { restorableDraft, type Draft } from "./drafts";
import {
  BIOPSY_WAIT_WORDS,
  IMAGING_OBS,
  biopsyPending,
  biopsyWait,
  caseComplete,
  diagnosisToCheck,
  imagingRecorded,
  recallAdvised,
  type Observations,
} from "./imaging";

/** The case page's steps: the field worker's screening, then the three clinician forms. */
export type CaseStep = "responses" | ClinicianFormKey;
export type FormStatuses = Record<ClinicianFormKey, FormStatus>;
type SavedForms = Record<ClinicianFormKey, EncounterApiResponse | null>;

/** The copy of a form this browser keeps for the signed-in user, or null. */
type CopyOf = (form: ClinicianFormKey) => Draft | null;

/** A form saved to Avni says itself whether it is a draft. Before the first save, a draft is what this browser holds. */
export function formStatuses(submitted: SavedForms, copyOf: CopyOf): FormStatuses {
  const of = (k: ClinicianFormKey): FormStatus => {
    const saved = submitted[k];
    if (saved) return savedStatus(saved, FORM_STATUS_OBS[k]);
    return restorableDraft(copyOf(k), null) ? "draft" : "not_started";
  };
  return { assessment: of("assessment"), imaging: of("imaging"), clinician: of("clinician") };
}

/**
 * The forms with changes kept in this browser that Avni does not have, a submitted form's included.
 * Marking the case complete would close it without them.
 */
export function unsentForms(submitted: SavedForms, copyOf: CopyOf): ClinicianFormKey[] {
  return CLINICIAN_FORM_KEYS.filter((k) => restorableDraft(copyOf(k), submitted[k]) !== null);
}

/** The line under a form's name on its step card. `inAvni`: the form is saved there; `unsent`: it has changes that are only here. */
export function stepLine(
  step: ClinicianFormKey,
  statuses: FormStatuses,
  imaging: Observations,
  review: Observations,
  { inAvni, unsent }: { inAvni: boolean; unsent: boolean },
): string {
  if (statuses[step] === "not_started") return step === "clinician" && !imagingRecorded(imaging) ? "After imaging results" : "Not started";
  if (statuses[step] === "draft") return inAvni ? "Draft" : "Draft · in this browser";
  const parts = ["Submitted"];
  const wait = biopsyWait(imaging, review);
  if (step === "imaging" && wait) parts.push(`biopsy ${BIOPSY_WAIT_WORDS[wait]}`);
  if (step === "clinician" && recallAdvised(review)) parts.push("recall advised");
  if (unsent) parts.push("changes not submitted");
  return parts.join(" · ");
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
  const completed = caseComplete(imaging, review);
  const toCheck = !completed && diagnosisToCheck(imaging, review);
  if (review[CASE_OBS.completedOn] && !completed) {
    notes.push(
      wait
        ? "This case was marked complete. It is open again because a biopsy is pending."
        : recall
          ? "This case was marked complete. It is open again because the final diagnosis advises a recall."
          : `This case was marked complete and has been opened again since.${toCheck ? "" : " Check that the final diagnosis still holds, then mark it complete."}`,
    );
  }
  if (wait === "advised_in_review") {
    const [stands, ask] = imaging[IMAGING_OBS.biopsyStatus] ? ["says “Not advised”", "correct the status"] : ["is not recorded", "record it"];
    notes.push(
      `The final diagnosis advises a biopsy, but Biopsy status in Imaging & reports ${stands}. If the diagnosis stands, ${ask} there. The case stays open until a biopsy result is recorded or the final diagnosis is changed.`,
    );
  }
  if (toCheck) {
    notes.push(
      "A biopsy result is recorded, and the final diagnosis still advises a biopsy. If the result settles it, change the final diagnosis. If another biopsy is needed, first write this result in the case notes, then set Biopsy status in Imaging & reports to “Advised – not yet done”: the form holds one result at a time.",
    );
  }
  if (recall) notes.push("The final diagnosis advises a recall. The case stays open until the final diagnosis is changed.");
  return notes;
}

/** What the case page says of an earlier case of hers: which one, where when that is another hospital, and what it needs. */
export function earlierNote({ caseId, hospital, needs }: EarlierCase, ofPage: string | null): string {
  const at = hospital && hospital !== ofPage ? ` at ${hospital}` : "";
  const which = `An earlier case of hers${caseId ? `, ${caseId}${at},` : at}`;
  switch (needs) {
    case "result_to_review":
      return `${which} has a biopsy result and no submitted clinician review.`;
    case "imaging_to_review":
      return `${which} has imaging results and no submitted clinician review.`;
    case "to_close":
      return `${which} has a biopsy result and is not marked complete. Check its final diagnosis there.`;
    default:
      return `${which} is still waiting for a biopsy (${BIOPSY_WAIT_WORDS[needs]}).`;
  }
}

/** What marking the case complete will do, for the question before it. The list has one row per woman, from her newest case. */
export function closingNote({ newest, earlierOpen }: { newest: boolean; earlierOpen: boolean }): string {
  if (newest && !earlierOpen) return "Marking the case complete moves it to Completed cases; its forms can still be updated.";
  const where = newest ? "She stays under Open cases until her earlier case is settled too." : "The list goes on showing her newer case.";
  return `Marking the case complete closes it; its forms can still be updated. ${where}`;
}

/** A submitted form offers Update only once an answer differs from what was submitted (workbook row 27). */
export const submitShown = (status: FormStatus, changed: boolean): boolean => status !== "submitted" || changed;
