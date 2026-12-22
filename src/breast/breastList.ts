import type { CatchmentLocationNode } from "@/api/impl";
import type { EncounterApiResponse } from "@/api/types";
import {
  BREAST_OBS,
  BREAST_VISITS,
  CASE_COMPLETED,
  CASE_OBS,
  FORM_DRAFT,
  FORM_STATUS_OBS,
  HIGH_RISK,
  LOW_RISK,
  type ClinicianFormKey,
} from "./breastConcepts";
import { codedAnswerName } from "@/constants/tanuhConcepts";
import { biopsyWait, caseProgress, imagingRecorded, nextPending, type BiopsyWait, type ProgressItem } from "./imaging";

export type FormStatus = "not_started" | "draft" | "submitted";
export type ReferralReason = "Red-flag symptom" | "AI high risk" | "FLW decision";

/** One referred woman: her newest referring screening and where the two clinician forms stand. */
export interface BreastCase {
  screeningUuid: string;
  subjectUuid: string;
  /** Her Patient ID, as the screening's Encounter ID carries it. */
  subjectId: string;
  /** The screening's own number in full, such as P4001BCS001: what the lists and the case page show and search by. Null when the screening carries none. */
  caseId: string | null;
  screenedOn: string;
  age: number | null;
  risk: typeof HIGH_RISK | typeof LOW_RISK | null;
  /** The hospital she was referred to: the picked one, else the name typed in. */
  hospital: string | null;
  /** The place picked for the referral, as Avni returns it: {type: name}, the place first, then each parent. Null for a typed name or none. */
  facilityPath: Record<string, string> | null;
  reason: ReferralReason;
  assessment: FormStatus;
  clinician: FormStatus;
  /** Where the Imaging & reports step stands, as the list's column words it. */
  imaging: ImagingStatus;
  /** The imaging step was saved as a draft, whatever the column shows first. */
  imagingDraft: boolean;
  /** The clinician assessment has not been started and cannot be submitted yet: imaging results are not in. */
  clinicianWaitsForImaging: boolean;
  /** What the case waits for of a biopsy that was advised or done, or null: what Biopsy pending counts (imaging.ts). */
  biopsyWait: BiopsyWait | null;
  /** Everything the case needs, in order, and the first of them still waited for. */
  progress: ProgressItem[];
  nextPending: ProgressItem | null;
  /** Someone pressed "Mark case complete". */
  completed: boolean;
}

export type ImagingStatus = "not_started" | "results_pending" | "biopsy_pending" | "draft" | "submitted";
export type CaseTab = "open" | "completed";
export type CaseTile = "assessment" | "imaging" | "biopsy" | "clinician" | "drafts" | "high";

/** The key a browser draft is listed under: the screening it belongs to and the form. */
export const draftMark = (screeningUuid: string, form: ClinicianFormKey): string => `${screeningUuid}|${form}`;

const done = (e: EncounterApiResponse): boolean => !e.Voided && e["Encounter date time"] != null;
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

/**
 * A Location answer comes back as {type: title}, the place itself first and then each parent up to
 * the State (avni-server ConceptService.checkAndReturnLocationAddress). The first is the place.
 */
export function placeName(value: unknown): string | null {
  if (typeof value === "string") return text(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const titles = Object.values(value as Record<string, unknown>).map(text).filter((t): t is string => !!t);
  return titles.length ? titles[0] : null;
}

function subjectId(screening: EncounterApiResponse): string {
  const encounterId = text(screening.observations?.[BREAST_OBS.encounterId]);
  const match = encounterId?.match(new RegExp(`^(.+?)${BREAST_VISITS.screening.idCode}\\d+$`));
  return match ? match[1] : screening["Subject ID"].slice(0, 8);
}

/**
 * The model's risk class on a screening. The form's decision rule writes it as a list of one answer,
 * so the API may return "HIGH RISK" or ["HIGH RISK"]; both are read.
 */
export function riskClassOf(obs: Record<string, unknown>): typeof HIGH_RISK | typeof LOW_RISK | null {
  const raw = obs[BREAST_OBS.riskClass];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === HIGH_RISK || value === LOW_RISK ? value : null;
}

/**
 * Whether a screening refers the woman for breast care. The health worker's own answer comes back as
 * "Yes"; a referral the form's decision rule makes comes back as ["Yes"], as Avni stores every coded
 * decision as a list. Both are read.
 */
export const referredForCare = (obs: Record<string, unknown> | undefined): boolean => codedAnswerName(obs?.[BREAST_OBS.refer]) === "Yes";

function reasonOf(obs: Record<string, unknown>): ReferralReason {
  if (codedAnswerName(obs[BREAST_OBS.anySymptoms]) === "Yes") return "Red-flag symptom";
  if (riskClassOf(obs) === HIGH_RISK) return "AI high risk";
  return "FLW decision";
}

/** The form visit that answers a screening: the newest one of that woman completed at or after it. */
export function formVisitFor(screening: EncounterApiResponse, visits: EncounterApiResponse[]): EncounterApiResponse | null {
  const at = screening["Encounter date time"]!;
  const hits = visits
    .filter((v) => v["Subject ID"] === screening["Subject ID"] && done(v) && v["Encounter date time"]! >= at)
    .sort((a, b) => b["Encounter date time"]!.localeCompare(a["Encounter date time"]!));
  return hits[0] ?? null;
}

function status(
  screening: EncounterApiResponse,
  visits: EncounterApiResponse[],
  form: ClinicianFormKey,
  drafts: ReadonlySet<string>,
): FormStatus {
  const visit = formVisitFor(screening, visits);
  if (visit) return savedStatus(visit, FORM_STATUS_OBS[form]);
  return drafts.has(draftMark(screening.ID, form)) ? "draft" : "not_started";
}

/** A saved form is a draft only when it says so; one saved before drafts were kept in Avni says nothing. */
export function savedStatus(visit: EncounterApiResponse, statusName: string): FormStatus {
  const raw = visit.observations?.[statusName];
  return (Array.isArray(raw) ? raw[0] : raw) === FORM_DRAFT ? "draft" : "submitted";
}

/** `keptHere`: an imaging form begun in this browser and not yet saved to Avni. */
function imagingStatus(visit: EncounterApiResponse | null, keptHere: boolean, biopsy: BiopsyWait | null): ImagingStatus {
  if (!visit) return keptHere ? "draft" : "not_started";
  if (!imagingRecorded(visit.observations ?? {})) return "results_pending";
  if (biopsy) return "biopsy_pending";
  return savedStatus(visit, FORM_STATUS_OBS.imaging) === "draft" ? "draft" : "submitted";
}

/**
 * The breast worklist: every woman by her newest completed screening that refers her, newest first
 * (a later screening that does not refer her does not take her off the list). A
 * form counts as submitted only when it was completed at or after that screening, so a woman
 * screened again starts afresh.
 */
export function buildBreastCases(
  screenings: EncounterApiResponse[],
  riskAssessments: EncounterApiResponse[],
  clinicianAssessments: EncounterApiResponse[],
  drafts: ReadonlySet<string>,
  imagingVisits: EncounterApiResponse[] = [],
): BreastCase[] {
  const newest = new Map<string, EncounterApiResponse>();
  for (const s of screenings) {
    if (!done(s) || !referredForCare(s.observations)) continue;
    const current = newest.get(s["Subject ID"]);
    if (!current || s["Encounter date time"]! > current["Encounter date time"]!) newest.set(s["Subject ID"], s);
  }
  return [...newest.values()]
    .sort((a, b) => b["Encounter date time"]!.localeCompare(a["Encounter date time"]!))
    .map((s) => {
      const obs = s.observations ?? {};
      const age = obs[BREAST_OBS.age];
      const assessment = status(s, riskAssessments, "assessment", drafts);
      const clinician = status(s, clinicianAssessments, "clinician", drafts);
      const imagingVisit = formVisitFor(s, imagingVisits);
      const imagingObs = imagingVisit?.observations ?? {};
      // A draft saved to Avni, or one kept only in this browser before anything was saved.
      const imagingDraft = imagingVisit
        ? savedStatus(imagingVisit, FORM_STATUS_OBS.imaging) === "draft"
        : drafts.has(draftMark(s.ID, "imaging"));
      const reviewObs = formVisitFor(s, clinicianAssessments)?.observations ?? {};
      const biopsy = biopsyWait(imagingObs, reviewObs);
      const progress = caseProgress(
        { assessment, imaging: imagingDraft ? "draft" : imagingVisit ? "submitted" : "not_started", clinician },
        imagingObs,
        reviewObs,
      );
      const caseStatus = reviewObs[CASE_OBS.status];
      return {
        screeningUuid: s.ID,
        subjectUuid: s["Subject ID"],
        subjectId: subjectId(s),
        caseId: text(obs[BREAST_OBS.encounterId]),
        screenedOn: s["Encounter date time"]!,
        age: typeof age === "number" ? age : null,
        risk: riskClassOf(obs),
        hospital: placeName(obs[BREAST_OBS.facility]) ?? text(obs[BREAST_OBS.otherFacility]),
        facilityPath: placePath(obs[BREAST_OBS.facility]),
        reason: reasonOf(obs),
        assessment,
        clinician,
        imaging: imagingStatus(imagingVisit, drafts.has(draftMark(s.ID, "imaging")), biopsy),
        imagingDraft,
        clinicianWaitsForImaging: clinician === "not_started" && !imagingRecorded(imagingObs),
        biopsyWait: biopsy,
        progress,
        nextPending: nextPending(progress),
        completed: (Array.isArray(caseStatus) ? caseStatus[0] : caseStatus) === CASE_COMPLETED,
      };
    });
}

/** A picked place as {type: name}, or null for anything else (a typed name, nothing). */
function placePath(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== "");
  return entries.length ? Object.fromEntries(entries) : null;
}

/**
 * The cases a user may see: those referred to a hospital in her own area. The referral matches a
 * place of her area by its kind and name, and by every parent both name (its district, its state),
 * so two hospitals of one name in different districts are told apart. A woman referred to a hospital
 * typed in by hand, or to none, belongs to no one's area and is listed for no one here.
 */
export function inFacilities(cases: BreastCase[], nodes: readonly CatchmentLocationNode[]): BreastCase[] {
  const inArea = areaMatcher(nodes);
  return cases.filter((c) => inArea(c.facilityPath));
}

/** Whether one screening's referral is to a place in the user's area: the case page's check, the list's rule. */
export function referredInArea(screeningObservations: Record<string, unknown> | undefined, nodes: readonly CatchmentLocationNode[]): boolean {
  return areaMatcher(nodes)(placePath(screeningObservations?.[BREAST_OBS.facility]));
}

/** A screening the list can show: completed, not voided, and a referral. */
const refers = (s: EncounterApiResponse): boolean => done(s) && referredForCare(s.observations);

/**
 * Whether the case page may open for the screening in its address. The screening must be one the list
 * can show and be referred into the user's area; and so must the woman's newest referring screening,
 * which is the case the list shows for her. The page shows and saves her newest forms, so once she is
 * screened again and referred elsewhere, an older screening's address no longer opens.
 */
export function mayOpenCase(
  opened: EncounterApiResponse,
  screeningsOfWoman: readonly EncounterApiResponse[],
  nodes: readonly CatchmentLocationNode[],
): boolean {
  if (!refers(opened) || !referredInArea(opened.observations, nodes)) return false;
  const newest = screeningsOfWoman
    .filter((s) => s["Subject ID"] === opened["Subject ID"] && refers(s))
    .reduce<EncounterApiResponse>((a, s) => (s["Encounter date time"]! > a["Encounter date time"]! ? s : a), opened);
  return referredInArea(newest.observations, nodes);
}

function areaMatcher(nodes: readonly CatchmentLocationNode[]): (path: Record<string, string> | null) => boolean {
  const byUuid = new Map(nodes.map((n) => [n.uuid, n]));
  const pathOf = (node: CatchmentLocationNode): Map<string, string> => {
    const path = new Map<string, string>();
    for (let x: CatchmentLocationNode | undefined = node, depth = 0; x && depth < 50; depth++) {
      path.set(x.type, x.name);
      x = x.parentUuid ? byUuid.get(x.parentUuid) : undefined;
    }
    return path;
  };
  const places = nodes.map((n) => ({ node: n, path: pathOf(n) }));
  return (facilityPath) => {
    const levels = Object.entries(facilityPath ?? {});
    if (!levels.length) return false;
    const [type, name] = levels[0];
    return places.some(
      ({ node, path }) => node.type === type && node.name === name && levels.every(([t, n]) => !path.has(t) || path.get(t) === n),
    );
  };
}

/** A hospital filter remembered from before, kept only while that hospital is still in the list. */
export const keptHospital = (saved: string | null, hospitals: readonly string[]): string | null =>
  saved && hospitals.includes(saved) ? saved : null;

export const inTab = (cases: BreastCase[], tab: CaseTab): BreastCase[] =>
  cases.filter((c) => (tab === "completed") === c.completed);

/** The filter tiles of each tab, in the order they are shown, after the tab's own "all" tile. */
export const TILES: Record<CaseTab, Array<{ key: CaseTile; label: string }>> = {
  open: [
    { key: "assessment", label: "Detailed assessment pending" },
    { key: "imaging", label: "Imaging pending" },
    { key: "biopsy", label: "Biopsy pending" },
    { key: "clinician", label: "Clinician review pending" },
    { key: "drafts", label: "Drafts in progress" },
    { key: "high", label: "High risk (AI)" },
  ],
  completed: [{ key: "high", label: "High risk (AI)" }],
};

const MATCHES: Record<CaseTile, (c: BreastCase) => boolean> = {
  assessment: (c) => c.assessment !== "submitted",
  imaging: (c) => c.imaging === "not_started" || c.imaging === "results_pending" || c.imaging === "draft",
  biopsy: (c) => c.biopsyWait !== null,
  clinician: (c) => c.clinician !== "submitted",
  drafts: (c) => c.assessment === "draft" || c.clinician === "draft" || c.imagingDraft,
  high: (c) => c.risk === HIGH_RISK,
};

export const tileCount = (cases: BreastCase[], tile: CaseTile): number => cases.filter(MATCHES[tile]).length;

/** One tab's rows under at most one tile and a Case ID search. */
export function filterCases(cases: BreastCase[], tile: CaseTile | null, search: string): BreastCase[] {
  const q = search.trim().toLowerCase();
  return cases.filter((c) => (!tile || MATCHES[tile](c)) && (!q || (c.caseId ?? "").toLowerCase().includes(q)));
}

/** The number beside the module's name: open cases in the user's hospitals. */
export const openCount = (cases: BreastCase[]): number => inTab(cases, "open").length;
