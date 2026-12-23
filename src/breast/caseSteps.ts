// Where a breast case stands, step by step: which step it opens on, which step cards show as done, what the page
// says above them, where a form says its answers are, and when a submitted form offers Update. Pure, so the page and
// its tests read the same rules.
import { format } from "date-fns";
import type { EncounterApiResponse } from "@/api/types";
import { lastSaved } from "./audit";
import type { AutosaveState } from "./autosave";
import { CASE_OBS, CLINICIAN_FORMS, CLINICIAN_FORM_KEYS, FORM_DRAFT, FORM_STATUS_OBS, type ClinicianFormKey } from "./breastConcepts";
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
  imagingResults,
  recallAdvised,
  type GroundTruth,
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

/**
 * The line under a form's name on its step card. `inAvni`: the form is saved there; `unsent`: it has changes that are
 * only here; `auto`: how its last automatic save ended, which may be after the user went on to another step.
 */
export function stepLine(
  step: ClinicianFormKey,
  statuses: FormStatuses,
  imaging: Observations,
  review: Observations,
  { inAvni, unsent, auto }: { inAvni: boolean; unsent: boolean; auto?: AutosaveState },
): string {
  if (auto === "conflict") return "Not saved: the form was changed meanwhile";
  if (statuses[step] === "not_started") return step === "clinician" && !imagingRecorded(imaging) ? "After imaging results" : "Not started";
  if (statuses[step] === "draft") return !inAvni ? "Draft · in this browser" : auto === "refused" ? "Draft · last changes not saved" : "Draft";
  const parts = ["Submitted"];
  const wait = biopsyWait(imaging, review);
  if (step === "imaging" && wait) parts.push(`biopsy ${BIOPSY_WAIT_WORDS[wait]}`);
  if (step === "clinician" && recallAdvised(review)) parts.push("recall advised");
  if (unsent) parts.push("unsent changes");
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
          : imaging[FORM_STATUS_OBS.imaging] === FORM_DRAFT
            ? "This case was marked complete. It is open again because it has a draft of Imaging & reports that is not submitted yet."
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
      "A biopsy result is recorded, and the final diagnosis still advises a biopsy. If the result settles it, change the final diagnosis. If another biopsy is needed, first write this result in the case notes. Then, in Imaging & reports, add its report under Additional documents and set Biopsy status to “Advised – not yet done”. The form holds one result at a time, so Update asks to remove this one with its report.",
    );
  }
  if (recall) notes.push("The final diagnosis advises a recall. The case stays open until the final diagnosis is changed.");
  return notes;
}

/**
 * What the case page says while it shows a draft of Imaging & reports in place of a submitted form (breastList.ts,
 * formVisitFor), or null. Without it the submitted results seem to be gone.
 */
export function overSubmittedNote(shown: EncounterApiResponse | null, behind: EncounterApiResponse | null): string | null {
  const submitted = (v: EncounterApiResponse) => savedStatus(v, FORM_STATUS_OBS.imaging) === "submitted";
  if (!shown || !behind || submitted(shown) || !submitted(behind)) return null;
  return `This case has two Imaging & reports forms. The page shows the draft, because it was saved with a pending biopsy or a higher BI-RADS. Submit it, or discard it to go back to the form submitted before${lastSaved(behind)}.`;
}

/** What the ground truth card adds while the results it is worked out from may still be being entered. */
export const outcomeNote = (outcome: GroundTruth | null, imaging: FormStatus): string | null =>
  outcome && imaging === "draft" ? "Imaging & reports is still a draft, so this outcome can change until it is submitted." : null;

/** What the case page says of an earlier case of hers: which one, where when that is another hospital, and what it needs. */
export function earlierNote({ caseId, hospital, needs }: EarlierCase, ofPage: string | null): string {
  const at = hospital && hospital !== ofPage ? ` at ${hospital}` : "";
  const which = `An earlier case of hers${caseId ? `, ${caseId}${at},` : at}`;
  switch (needs) {
    case "result_to_review":
      return `${which} has a biopsy result and no submitted clinician review.`;
    case "imaging_to_review":
      return `${which} has imaging results and no submitted clinician review.`;
    case "imaging_to_finish":
      return `${which} has some of its imaging results and still waits for the others.`;
    case "to_close":
      return `${which} has a biopsy result and is not marked complete. Check its final diagnosis there.`;
    case "reopened":
      return `${which} was marked complete and has been opened again since. Check its final diagnosis there.`;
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

/** Whose form it is, beside its submit button: the header that says so scrolls away on a long form. */
export const caseLine = (caseId: string | null, age: unknown): string =>
  `${caseId ? `Case ${caseId}` : "Case ID not recorded"}${typeof age === "number" ? ` · ${age} years` : ""}`;

export const savedText = (caseId: string | null, form: ClinicianFormKey): string => `${caseId ? `Case ${caseId}: ` : ""}${CLINICIAN_FORMS[form].title} saved.`;

/** A submitted form offers Update only once an answer differs from what was submitted (workbook row 27). */
export const submitShown = (status: FormStatus, changed: boolean): boolean => status !== "submitted" || changed;

/** What the page knows of how one form's saving stands. */
interface Saving {
  form: ClinicianFormKey;
  status: FormStatus;
  /** The form's automatic saves, as last told (autosave.ts). */
  auto: { state: AutosaveState; at: Date; reason?: string } | undefined;
  /** What was changed on this page since the form was drawn (caseSaves.ts); undefined when nothing was. */
  changed: { unsaved: boolean; kept: boolean } | undefined;
}

const when = (iso: string): string => format(new Date(iso), "d MMM yyyy, HH:mm");

/** Where a form's answers are, under its progress bar. `copy`: what this browser keeps of it; `savedOn`: when Avni last saved it. */
export function savedNote({ form, status, auto, changed, copy, savedOn }: Saving & { copy: Draft | null; savedOn: string | undefined }): string | null {
  const found = copy && !changed ? when(copy.savedAt) : null; // left from before, not typed on this page
  if (status === "submitted") {
    if (!copy) return "Submitted";
    return found ? `Submitted · unsaved changes from ${found} restored` : "Submitted · unsaved changes kept in this browser until you sign out";
  }
  if (form === "clinician" && copy) return `Kept in this browser until you submit or sign out${found ? ` · last change ${found}` : ""}`;
  const here = copy ? " · kept in this browser" : "";
  switch (auto?.state) {
    case "waiting":
      return copy ? "Kept in this browser, not in Avni yet" : "Not saved yet";
    case "saving":
      return "Saving the draft to Avni…";
    case "saved":
      return `Draft saved to Avni at ${format(auto.at, "HH:mm")}`;
    case "retry":
      return `Not saved to Avni yet, trying again soon${here}`;
    case "refused":
      return `Not saved to Avni${here}`;
    case "conflict":
      return "Not saved to Avni: the form was changed meanwhile";
  }
  if (copy) return `Kept in this browser, not in Avni yet${found ? ` · last change ${found}` : ""}`;
  return savedOn ? `Draft in Avni · last saved ${when(savedOn)}` : null;
}

/** What has to be said about a form's answers beside that note, or null: that they are not being saved, and why. */
export function formWarning({ form, status, auto, changed }: Saving): string | null {
  if (auto?.state === "conflict") {
    // The reason says who saved it, that it was her own other window, or that it was discarded (submit.ts).
    const why = `${auto.reason ?? "This form was changed"} while you were working on it, so your answers are no longer being saved`;
    return changed?.kept === false
      ? `${why}, and this browser could not keep them. Note what you need before you open the form again.`
      : `${why}. Open the form again: your answers are then listed above it, and you can put them back.`;
  }
  if (auto?.state === "refused") return auto.reason ?? null;
  const goesByItself = status !== "submitted" && form !== "clinician";
  if (goesByItself || !changed?.unsaved || changed.kept) return null;
  return "This browser could not keep your answers. Submit or update the form before you leave this step, or they are lost.";
}

/** What looking again for imaging results found, under a review that waits for them, or null when none is missing. */
export function checkedNote(imaging: Observations, at: Date): string | null {
  if (imagingRecorded(imaging)) return null;
  const { recorded, missing } = imagingResults(imaging);
  const time = format(at, "HH:mm");
  if (!recorded.length) return `No results yet at ${time}.`;
  const named = (names: string[], between: string) => names.map((name) => name.replace(/^PS /, "")).join(between);
  return `Checked at ${time}: ${named(recorded, " and ")} ${recorded.length === 1 ? "is" : "are"} in. Still missing: ${named(missing, ", ")}.`;
}

/** Why a clinician review cannot be submitted yet, or null. `checked`: what the last look for results found (checkedNote). */
export function reviewHeld({ form, status, changed }: Pick<Saving, "form" | "status" | "changed">, imaging: Observations, checked: string | null): string | null {
  if (form !== "clinician" || status === "submitted" || imagingRecorded(imaging)) return null;
  return [
    "This can be submitted once imaging results are recorded in Imaging & reports, or imaging is marked not performed.",
    changed?.kept === false ? null : "Your answers are kept in this browser until then, or until you sign out.",
    checked,
  ]
    .filter(Boolean)
    .join(" ");
}
