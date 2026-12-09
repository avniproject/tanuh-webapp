// PE-317: what the Imaging & reports step records, and the rules the case page and the list read
// from it. The names mirror the "Breast Imaging and Reports" form of the bundle round that adds
// it; the option texts are exact answer names, so casing or dash drift silently breaks a rule.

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

const mammogramRecorded = (obs: Observations): boolean =>
  !!answer(obs, IMAGING_OBS.mammogramBirads) && !!answer(obs, IMAGING_OBS.density);
const ultrasoundRecorded = (obs: Observations): boolean => !!answer(obs, IMAGING_OBS.ultrasoundBirads);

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

/** A biopsy that was advised or done and whose result is not recorded yet. */
export function biopsyPending(obs: Observations): boolean {
  const status = answer(obs, IMAGING_OBS.biopsyStatus);
  if (status === BIOPSY_STATUS.advised || status === BIOPSY_STATUS.awaited) return true;
  return status === BIOPSY_STATUS.available && !answer(obs, IMAGING_OBS.biopsyResult);
}

const biradsNumber = (value: string | null): number | null => {
  const match = value?.match(/(\d)\s*$/);
  return match ? Number(match[1]) : null;
};

/**
 * The ground truth outcome: High when any BI-RADS is 3, 4 or 5, or breast density is C or D; Low
 * otherwise; null until the results of every test performed are recorded. The rule is the wireframe's and awaits PinkShield's
 * confirmation (PE-317, open decisions), so it lives in this one function.
 */
/** The answers the ground truth is worked out from. */
export const GROUND_TRUTH_INPUTS: readonly string[] = [
  IMAGING_OBS.performed,
  IMAGING_OBS.mammogramBirads,
  IMAGING_OBS.ultrasoundBirads,
  IMAGING_OBS.density,
];

export function groundTruth(obs: Observations): GroundTruth | null {
  // Not until every test that was performed has its results: a half-filled draft has no outcome yet.
  if (!imagingRecorded(obs)) return null;
  const birads = [answer(obs, IMAGING_OBS.mammogramBirads), answer(obs, IMAGING_OBS.ultrasoundBirads)].map(biradsNumber);
  const density = answer(obs, IMAGING_OBS.density);
  const high = birads.some((n) => n !== null && n >= 3 && n <= 5) || (!!density && /^[CD]\b/.test(density));
  return high ? "High" : "Low";
}

const stepState = (status: StepStatus): ProgressState =>
  status === "submitted" ? "done" : status === "draft" ? "draft" : "pending";

/**
 * The case progress panel: one item per thing the case needs, in the order it is done. Imaging
 * breaks into one item per test performed, and a biopsy appears only once one was advised.
 */
export function caseProgress(
  steps: { assessment: StepStatus; imaging: StepStatus; clinician: StepStatus },
  imaging: Observations,
): ProgressItem[] {
  const items: ProgressItem[] = [{ label: "Additional assessment", state: stepState(steps.assessment) }];
  const performed = answer(imaging, IMAGING_OBS.performed);
  if (!performed) {
    items.push({ label: "Imaging results", state: "pending", note: "not yet recorded" });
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
  const biopsy = answer(imaging, IMAGING_OBS.biopsyStatus);
  if (biopsy && biopsy !== BIOPSY_STATUS.notAdvised) {
    const waiting = biopsyPending(imaging);
    items.push({
      label: "Biopsy result",
      state: waiting ? "pending" : "done",
      note: !waiting ? undefined : biopsy === BIOPSY_STATUS.advised ? "advised – not yet done" : "done – result awaited",
    });
  }
  items.push({ label: "Clinician assessment", state: stepState(steps.clinician) });
  return items;
}

/** How many items still stand between the case and "Mark case complete". */
export const pendingItems = (items: ProgressItem[]): number =>
  items.filter((i) => i.state === "pending" || i.state === "draft").length;

/** The first thing the case waits for, for the list's "Next pending" column. */
export const nextPending = (items: ProgressItem[]): ProgressItem | null =>
  items.find((i) => i.state === "pending" || i.state === "draft") ?? null;
