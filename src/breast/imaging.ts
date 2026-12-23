// PE-317: what the Imaging & reports step records, and the rules the case page and the list read
// from it. The names mirror the "Breast Imaging and Reports" form of the bundle round that adds
// it; the option texts are exact answer names, so casing or dash drift silently breaks a rule.
import { CASE_COMPLETED, CASE_OBS, FORM_DRAFT, FORM_STATUS_OBS, REVIEW_OBS } from "./breastConcepts";

export const IMAGING_OBS = {
  performed: "PS Imaging performed",
  mammogramBirads: "PS Mammogram BI-RADS",
  density: "PS Breast density",
  ultrasoundBirads: "PS Ultrasound BI-RADS",
  biopsyStatus: "PS Biopsy status",
  biopsyResult: "PS Biopsy result",
  groundTruth: "PS Ground truth outcome",
  formStatus: "PS Imaging form status",
} as const;

export const IMAGING_PERFORMED = {
  mammogram: "Mammogram",
  ultrasound: "Ultrasound",
  both: "Mammogram and ultrasound",
  none: "Not performed",
} as const;

export const BIOPSY_STATUS = {
  notAdvised: "Not advised",
  advised: "Advised – not yet done",
  awaited: "Done – result awaited",
  available: "Result available",
} as const;

export type Observations = Record<string, unknown>;
export type GroundTruth = "High" | "Low";
/** Where one item of a case stands. "na" is an item the case does not need, such as imaging not performed. */
export type ProgressState = "done" | "draft" | "pending" | "na";
export interface ProgressItem {
  label: string;
  state: ProgressState;
  note?: string;
}
/** Where a clinician-filled form stands, as the page already tracks it. */
export type StepStatus = "not_started" | "draft" | "submitted";

/** A coded answer arrives as its name, or as a list of one name when a rule wrote it. */
function answer(obs: Observations, name: string): string | null {
  const raw = obs[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

// Read by the words in the answer, whatever their capitals: "Mammogram and Ultrasound" became
// "Mammogram and ultrasound" in Avni on 4 Dec 2026, and an org not yet renamed must read the same.
const hadMammogram = (performed: string | null): boolean => /mammogram/i.test(performed ?? "");
const hadUltrasound = (performed: string | null): boolean => /ultrasound/i.test(performed ?? "");

/** The results each test has to bring. */
const MAMMOGRAM_RESULTS: readonly string[] = [IMAGING_OBS.mammogramBirads, IMAGING_OBS.density];
const ULTRASOUND_RESULTS: readonly string[] = [IMAGING_OBS.ultrasoundBirads];

const mammogramRecorded = (obs: Observations): boolean => MAMMOGRAM_RESULTS.every((name) => answer(obs, name));
const ultrasoundRecorded = (obs: Observations): boolean => ULTRASOUND_RESULTS.every((name) => answer(obs, name));

/**
 * Whether the imaging results the clinician assessment waits for are in: every test that was
 * performed has its BI-RADS (and, for a mammogram, its density), or imaging was marked not
 * performed. A biopsy never counts here, so a pending one cannot hold the clinician up.
 */
export function imagingRecorded(obs: Observations): boolean {
  const performed = answer(obs, IMAGING_OBS.performed);
  if (!performed) return false;
  if (performed === IMAGING_PERFORMED.none) return true;
  return (!hadMammogram(performed) || mammogramRecorded(obs)) && (!hadUltrasound(performed) || ultrasoundRecorded(obs));
}

/** Of the results that the tests performed have to bring, those that are in and those still missing. */
export function imagingResults(obs: Observations): { recorded: string[]; missing: string[] } {
  const performed = answer(obs, IMAGING_OBS.performed);
  const due = [...(hadMammogram(performed) ? MAMMOGRAM_RESULTS : []), ...(hadUltrasound(performed) ? ULTRASOUND_RESULTS : [])];
  return { recorded: due.filter((name) => answer(obs, name)), missing: due.filter((name) => !answer(obs, name)) };
}

/** Whether any test that was performed has its BI-RADS: there is something to look at, though more may be to come. */
export function imagingResultIn(obs: Observations): boolean {
  const performed = answer(obs, IMAGING_OBS.performed);
  return (hadMammogram(performed) && !!answer(obs, IMAGING_OBS.mammogramBirads)) || (hadUltrasound(performed) && ultrasoundRecorded(obs));
}

/** The answers a clinician review is made on. */
const REVIEWED: readonly string[] = [
  IMAGING_OBS.performed,
  IMAGING_OBS.mammogramBirads,
  IMAGING_OBS.density,
  IMAGING_OBS.ultrasoundBirads,
  IMAGING_OBS.biopsyStatus,
  IMAGING_OBS.biopsyResult,
];

/**
 * Those answers where two readings of Imaging & reports differ, each in words. The time of the last save is
 * not compared: a file added, or the same answers saved again, changes nothing a review was made on.
 */
export function imagingChanges(before: Observations, now: Observations): string[] {
  return REVIEWED.flatMap((name) => {
    const [was, is] = [answer(before, name), answer(now, name)];
    if (was === is) return [];
    const label = name.replace(/^PS /, "");
    return [is ? `${label} is now ${is}${was ? ` (was ${was})` : ""}` : `${label} is no longer recorded (was ${was})`];
  });
}

/** What a submitted review concludes; a draft concludes nothing yet. A review saved before forms kept a status is submitted. */
const submittedDiagnosis = (review: Observations): string =>
  answer(review, FORM_STATUS_OBS.clinician) === FORM_DRAFT ? "" : (answer(review, REVIEW_OBS.finalDiagnosis) ?? "");

/** Read by its words: the dash in the answer differs between sites. */
const biopsyAdvised = (review: Observations): boolean => /biopsy advised/i.test(submittedDiagnosis(review));

/** Whether a review comes to advise a biopsy that its last saved version did not. */
export const newlyAdvisesBiopsy = (before: Observations, now: Observations): boolean => biopsyAdvised(now) && !biopsyAdvised(before);

/** A draft may still hold a result whose status was changed since (submit.ts): there it counts under its own status only. */
export function biopsyResultIn(imaging: Observations): boolean {
  if (answer(imaging, IMAGING_OBS.biopsyResult) === null) return false;
  return answer(imaging, FORM_STATUS_OBS.imaging) !== FORM_DRAFT || answer(imaging, IMAGING_OBS.biopsyStatus) === BIOPSY_STATUS.available;
}

/** What is still awaited of a biopsy. */
export type BiopsyWait = "to_be_done" | "result_awaited" | "result_to_enter" | "advised_in_review";

/** The words after "Biopsy pending", on the list and on the case page. */
export const BIOPSY_WAIT_WORDS: Record<BiopsyWait, string> = {
  to_be_done: "to be done",
  result_awaited: "result awaited",
  result_to_enter: "result not entered",
  advised_in_review: "to be done",
};

/**
 * The one rule for a pending biopsy: what the case still waits for, or null. The Biopsy status in Imaging &
 * reports decides. Where it is empty or says "Not advised", a submitted review whose final diagnosis advises
 * a biopsy counts too (22 Dec 2026: such a case showed nothing pending and could be closed). A recorded
 * result ends the wait, and so does any other status, such as one the form may get for a biopsy that will
 * not happen.
 */
export function biopsyWait(imaging: Observations, review: Observations): BiopsyWait | null {
  const status = answer(imaging, IMAGING_OBS.biopsyStatus);
  if (status === BIOPSY_STATUS.advised) return "to_be_done";
  if (status === BIOPSY_STATUS.awaited) return "result_awaited";
  if (biopsyResultIn(imaging)) return null;
  if (status === BIOPSY_STATUS.available) return "result_to_enter";
  if (status && status !== BIOPSY_STATUS.notAdvised) return null;
  return biopsyAdvised(review) ? "advised_in_review" : null;
}

export const biopsyPending = (imaging: Observations, review: Observations): boolean => biopsyWait(imaging, review) !== null;

/**
 * A biopsy result is in and the final diagnosis still advises a biopsy. Either nobody has changed the diagnosis since,
 * or another biopsy is wanted, which the forms cannot say while they hold the first one. Nothing counts as pending, so
 * the app says it in words and does not offer to complete the case.
 */
export const diagnosisToCheck = (imaging: Observations, review: Observations): boolean =>
  biopsyResultIn(imaging) && biopsyAdvised(review) && !biopsyPending(imaging, review);

/** The final diagnosis asks the woman back. Nothing on the forms records that she came, so it stands until the diagnosis is changed. */
export const recallAdvised = (review: Observations): boolean => /recall advised/i.test(submittedDiagnosis(review));

/**
 * What can still be pending on a case after its review: a biopsy, a recall, or a draft of Imaging & reports. The case
 * cannot be completed with a draft on it, but one can come up afterwards (breastList.ts, formVisitFor).
 */
export const followUpPending = (imaging: Observations, review: Observations): boolean =>
  biopsyPending(imaging, review) || recallAdvised(review) || answer(imaging, FORM_STATUS_OBS.imaging) === FORM_DRAFT;

/** Somebody marked the case complete: recorded on the clinician review. */
export const markedComplete = (review: Observations): boolean => answer(review, CASE_OBS.status) === CASE_COMPLETED;

/**
 * Whether the case is complete: marked so, and nothing has become pending since. An update that brings up a
 * biopsy or a recall also writes the case back to Open (submit.ts); this reading covers the cases closed
 * before that was done, and a write that did not reach Avni.
 */
export const caseComplete = (imaging: Observations, review: Observations): boolean => markedComplete(review) && !followUpPending(imaging, review);

/** The BI-RADS numbers of the tests performed: a draft may hold the results of one that is no longer named (submit.ts). */
function biradsOf(obs: Observations): number[] {
  const performed = answer(obs, IMAGING_OBS.performed);
  const named = [...(hadMammogram(performed) ? [IMAGING_OBS.mammogramBirads] : []), ...(hadUltrasound(performed) ? [IMAGING_OBS.ultrasoundBirads] : [])];
  return named.flatMap((name) => answer(obs, name)?.match(/\d(?=\s*$)/) ?? []).map(Number);
}

/** The highest BI-RADS of a form where it is 3 or more, so that somebody has to act on it; otherwise 0. */
export const raisedBirads = (obs: Observations): number => Math.max(0, ...biradsOf(obs).filter((n) => n >= 3));

/** The answers the ground truth is worked out from. */
export const GROUND_TRUTH_INPUTS: readonly string[] = [
  IMAGING_OBS.performed,
  IMAGING_OBS.mammogramBirads,
  IMAGING_OBS.ultrasoundBirads,
  IMAGING_OBS.density,
];

/**
 * The ground truth outcome: High when any BI-RADS is 3, 4 or 5, or breast density is C or D; Low
 * otherwise; null until the results of every test performed are recorded. Only the tests performed count (biradsOf).
 * The rule is the wireframe's and awaits PinkShield's confirmation (PE-317, open decisions), so it lives in this one
 * function.
 */
export function groundTruth(obs: Observations): GroundTruth | null {
  // Not until every test that was performed has its results: a half-filled draft has no outcome yet.
  if (!imagingRecorded(obs)) return null;
  const density = hadMammogram(answer(obs, IMAGING_OBS.performed)) ? answer(obs, IMAGING_OBS.density) : null;
  const high = biradsOf(obs).some((n) => n >= 3 && n <= 5) || (!!density && /^[CD]\b/.test(density));
  return high ? "High" : "Low";
}

const stepState = (status: StepStatus): ProgressState =>
  status === "submitted" ? "done" : status === "draft" ? "draft" : "pending";

/**
 * What the case needs, one item per thing, in the order it is done. Imaging breaks into one item per
 * test performed. A biopsy and a recall appear only once advised, after the clinician review, which
 * waits for neither.
 */
export function caseProgress(
  steps: { assessment: StepStatus; imaging: StepStatus; clinician: StepStatus },
  imaging: Observations,
  review: Observations,
): ProgressItem[] {
  const items: ProgressItem[] = [{ label: "Detailed assessment", state: stepState(steps.assessment) }];
  const performed = answer(imaging, IMAGING_OBS.performed);
  if (!performed) {
    items.push({ label: "Imaging results", state: "pending" });
  } else if (performed === IMAGING_PERFORMED.none) {
    items.push({ label: "Imaging", state: "na", note: "not performed" });
  } else {
    if (hadMammogram(performed)) {
      items.push({ label: "Mammogram results", state: mammogramRecorded(imaging) ? "done" : "pending" });
    }
    if (hadUltrasound(performed)) {
      items.push({ label: "Ultrasound results", state: ultrasoundRecorded(imaging) ? "done" : "pending" });
    }
  }
  // Results saved in a draft are in, but the form is not finished: the case cannot be completed on it.
  if (performed && steps.imaging === "draft") items.push({ label: "Imaging & reports", state: "draft" });
  items.push({ label: "Clinician review", state: stepState(steps.clinician) });
  const wait = biopsyWait(imaging, review);
  const status = answer(imaging, IMAGING_OBS.biopsyStatus);
  if (wait) items.push({ label: "Biopsy result", state: "pending", note: BIOPSY_WAIT_WORDS[wait] });
  else if (status && status !== BIOPSY_STATUS.notAdvised) items.push({ label: "Biopsy result", state: "done" });
  if (recallAdvised(review)) items.push({ label: "Recall visit", state: "pending", note: "advised in the final diagnosis" });
  return items;
}

const waitedFor = (i: ProgressItem): boolean => i.state === "pending" || i.state === "draft";

/** How many items still stand between the case and "Mark case complete". */
export const pendingItems = (items: ProgressItem[]): number => items.filter(waitedFor).length;

/** Those items by name, in order, with what a draft, a biopsy or a recall still needs. */
export const pendingNames = (items: ProgressItem[]): string =>
  items
    .filter(waitedFor)
    .map((i) => {
      const needs = i.state === "draft" ? "draft" : i.note;
      return needs ? `${i.label} (${needs})` : i.label;
    })
    .join(", ");

/** The first thing the case waits for, for the list's "Next pending" column. */
export const nextPending = (items: ProgressItem[]): ProgressItem | null => items.find(waitedFor) ?? null;
