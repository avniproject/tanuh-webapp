import type { CatchmentLocationNode } from "@/api/impl";
import type { EncounterApiResponse } from "@/api/types";
import {
  BREAST_OBS,
  BREAST_VISITS,
  CLINICIAN_FORM_KEYS,
  FORM_DRAFT,
  FORM_REFERENCE,
  FORM_STATUS_OBS,
  HIGH_RISK,
  LOW_RISK,
  type ClinicianFormKey,
} from "./breastConcepts";
import { codedAnswerName } from "@/constants/tanuhConcepts";
import { draftMark, restorableDraft, type Draft } from "./drafts";
import { biopsyWait, caseComplete, caseProgress, imagingRecorded, nextPending, type BiopsyWait, type ProgressItem } from "./imaging";

export type FormStatus = "not_started" | "draft" | "submitted";
export type ReferralReason = "Red-flag symptom" | "AI high risk" | "FLW decision";

/** An earlier case of a woman who was referred again since, still waiting for a biopsy. */
export interface EarlierCase {
  screeningUuid: string;
  caseId: string | null;
  wait: BiopsyWait;
  /** Where that case was referred, as BreastCase.facilityPath: it is named only to users of that area. */
  facilityPath: Record<string, string> | null;
}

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
  /** Submitted forms with changes kept in this browser and not sent with Update: the list would show nothing of them otherwise. */
  unsent: ClinicianFormKey[];
  /** The list has one row per woman, from her newest referral; a biopsy still awaited on the case before it is kept in sight here. */
  earlierBiopsy: EarlierCase | null;
  /** Someone pressed "Mark case complete", and no biopsy or recall is pending since. */
  completed: boolean;
}

export type ImagingStatus = "not_started" | "results_pending" | "biopsy_pending" | "draft" | "submitted";
export type CaseTab = "open" | "completed";
export type CaseTile = "assessment" | "imaging" | "biopsy" | "clinician" | "drafts" | "high";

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

/**
 * The form visit that answers a screening: the newest completed one that belongs to it. A form names its screening in
 * its External ID (submit.ts), and then goes by that alone, so a corrected screening date loses nothing. One without
 * such a reference, saved before a booked visit was given one, goes by its date: from the screening `until` her next
 * referral, which starts another case (nextReferralAt).
 */
export function formVisitFor(screening: EncounterApiResponse, visits: EncounterApiResponse[], until: string | null): EncounterApiResponse | null {
  const from = screening["Encounter date time"]!;
  const belongs = (v: EncounterApiResponse): boolean => {
    const named = v["External ID"]?.match(FORM_REFERENCE)?.[1];
    if (named) return named === screening.ID || named.startsWith(`${screening.ID}-`);
    const at = v["Encounter date time"]!;
    return at >= from && (until === null || at < until);
  };
  return visits.filter((v) => v["Subject ID"] === screening["Subject ID"] && done(v) && belongs(v)).reduce<EncounterApiResponse | null>(newer, null);
}

const newer = (a: EncounterApiResponse | null, b: EncounterApiResponse): EncounterApiResponse =>
  a && a["Encounter date time"]! >= b["Encounter date time"]! ? a : b;

/** A screening the list can show: completed, not voided, and a referral. Each one is a case. */
const refers = (s: EncounterApiResponse): boolean => done(s) && referredForCare(s.observations);

/** Her referrals, oldest first. */
const referralsOf = (subjectUuid: string, screenings: readonly EncounterApiResponse[]): EncounterApiResponse[] =>
  screenings
    .filter((s) => s["Subject ID"] === subjectUuid && refers(s))
    .sort((a, b) => a["Encounter date time"]!.localeCompare(b["Encounter date time"]!));

/** When her next case begins: the date of her first referral after this screening, or null for her newest. */
export const nextReferralAt = (screening: EncounterApiResponse, screenings: readonly EncounterApiResponse[]): string | null =>
  referralsOf(screening["Subject ID"], screenings).find((s) => s["Encounter date time"]! > screening["Encounter date time"]!)?.["Encounter date time"] ?? null;

/** Her newest case before this one that still waits for a biopsy, or null. */
export function earlierBiopsy(
  screening: EncounterApiResponse,
  screenings: readonly EncounterApiResponse[],
  imagingVisits: EncounterApiResponse[],
  reviews: EncounterApiResponse[],
): EarlierCase | null {
  const before = referralsOf(screening["Subject ID"], screenings).filter((s) => s["Encounter date time"]! < screening["Encounter date time"]!);
  for (const s of before.reverse()) {
    const answersIn = (visits: EncounterApiResponse[]) => formVisitFor(s, visits, nextReferralAt(s, screenings))?.observations ?? {};
    const wait = biopsyWait(answersIn(imagingVisits), answersIn(reviews));
    const obs = s.observations ?? {};
    if (wait) return { screeningUuid: s.ID, caseId: text(obs[BREAST_OBS.encounterId]), wait, facilityPath: placePath(obs[BREAST_OBS.facility]) };
  }
  return null;
}

/** A saved form is a draft only when it says so; one saved before drafts were kept in Avni says nothing. */
export function savedStatus(visit: EncounterApiResponse, statusName: string): FormStatus {
  const raw = visit.observations?.[statusName];
  return (Array.isArray(raw) ? raw[0] : raw) === FORM_DRAFT ? "draft" : "submitted";
}

/** `step`: where the form itself stands, a draft kept only in this browser included. */
function imagingStatus(visit: EncounterApiResponse | null, step: FormStatus, biopsy: BiopsyWait | null): ImagingStatus {
  if (!visit) return step;
  if (!imagingRecorded(visit.observations ?? {})) return "results_pending";
  return biopsy ? "biopsy_pending" : step;
}

/**
 * The breast worklist: every woman by her newest completed screening that refers her, newest first
 * (a later screening that does not refer her does not take her off the list). Each
 * screening has its own forms (formVisitFor), so a woman referred again starts afresh. `drafts` are the copies kept in this browser, by mark (drafts.ts, keptDrafts).
 */
export function buildBreastCases(
  screenings: EncounterApiResponse[],
  riskAssessments: EncounterApiResponse[],
  clinicianAssessments: EncounterApiResponse[],
  drafts: ReadonlyMap<string, Draft>,
  imagingVisits: EncounterApiResponse[] = [],
): BreastCase[] {
  // Each woman's own visits, so that a long list is not searched through again for every row.
  const [hers, ...forms] = [screenings.filter(refers), riskAssessments, imagingVisits, clinicianAssessments].map(bySubject);
  return [...hers.values()]
    .map((referrals) => referrals.reduce<EncounterApiResponse | null>(newer, null)!)
    .sort((a, b) => b["Encounter date time"]!.localeCompare(a["Encounter date time"]!))
    .map((s) => {
      const [assessments, imaging, reviews] = forms.map((visits) => visits.get(s["Subject ID"]) ?? []);
      const obs = s.observations ?? {};
      const age = obs[BREAST_OBS.age];
      const saved: Record<ClinicianFormKey, EncounterApiResponse | null> = {
        assessment: formVisitFor(s, assessments, null),
        imaging: formVisitFor(s, imaging, null),
        clinician: formVisitFor(s, reviews, null),
      };
      // A copy here counts while the case page would bring it back, and no longer.
      const keptHere = (k: ClinicianFormKey): boolean =>
        restorableDraft(drafts.get(draftMark(s.ID, k)) ?? null, saved[k]?.audit?.["Last modified at"]) !== null;
      // A form saved to Avni says itself whether it is a draft; before the first save, a copy here makes it one.
      const statusOf = (k: ClinicianFormKey): FormStatus => {
        const visit = saved[k];
        if (visit) return savedStatus(visit, FORM_STATUS_OBS[k]);
        return keptHere(k) ? "draft" : "not_started";
      };
      const steps = { assessment: statusOf("assessment"), imaging: statusOf("imaging"), clinician: statusOf("clinician") };
      const imagingObs = saved.imaging?.observations ?? {};
      const reviewObs = saved.clinician?.observations ?? {};
      const biopsy = biopsyWait(imagingObs, reviewObs);
      const progress = caseProgress(steps, imagingObs, reviewObs);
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
        assessment: steps.assessment,
        clinician: steps.clinician,
        imaging: imagingStatus(saved.imaging, steps.imaging, biopsy),
        imagingDraft: steps.imaging === "draft",
        clinicianWaitsForImaging: steps.clinician === "not_started" && !imagingRecorded(imagingObs),
        biopsyWait: biopsy,
        progress,
        nextPending: nextPending(progress),
        unsent: CLINICIAN_FORM_KEYS.filter((k) => steps[k] === "submitted" && keptHere(k)),
        earlierBiopsy: earlierBiopsy(s, hers.get(s["Subject ID"])!, imaging, reviews),
        completed: caseComplete(imagingObs, reviewObs),
      };
    });
}

function bySubject(visits: EncounterApiResponse[]): Map<string, EncounterApiResponse[]> {
  const out = new Map<string, EncounterApiResponse[]>();
  for (const v of visits) {
    const list = out.get(v["Subject ID"]);
    if (list) list.push(v);
    else out.set(v["Subject ID"], [v]);
  }
  return out;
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
 * typed in by hand, or to none, belongs to no one's area and is listed for no one here. An earlier
 * case of hers referred outside the area is not named either.
 */
export function inFacilities(cases: BreastCase[], nodes: readonly CatchmentLocationNode[]): BreastCase[] {
  const inArea = areaMatcher(nodes);
  return cases
    .filter((c) => inArea(c.facilityPath))
    .map((c) => (c.earlierBiopsy && !inArea(c.earlierBiopsy.facilityPath) ? { ...c, earlierBiopsy: null } : c));
}

/** Whether one screening's referral is to a place in the user's area: the case page's check, the list's rule. */
export function referredInArea(screeningObservations: Record<string, unknown> | undefined, nodes: readonly CatchmentLocationNode[]): boolean {
  return pathInArea(placePath(screeningObservations?.[BREAST_OBS.facility]), nodes);
}

export const pathInArea = (path: Record<string, string> | null, nodes: readonly CatchmentLocationNode[]): boolean => areaMatcher(nodes)(path);

/**
 * Whether the case page may open for the screening in its address. The screening must be one the list
 * can show and be referred into the user's area; and so must the woman's newest referring screening,
 * which is the case the list shows for her. Once she is screened again and referred elsewhere she is
 * that hospital's patient, and an older screening's address no longer opens here.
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

/** Nothing is left to do for her: the case is complete, and no earlier one of hers waits for a biopsy. */
const settled = (c: BreastCase): boolean => c.completed && !c.earlierBiopsy;

export const inTab = (cases: BreastCase[], tab: CaseTab): BreastCase[] => cases.filter((c) => (tab === "completed") === settled(c));

export const TAB_LABEL: Record<CaseTab, string> = { open: "Open cases", completed: "Completed cases" };
/** Each tab's first tile, which filters nothing. */
export const ALL_TILE: Record<CaseTab, string> = { open: "All open cases", completed: "Completed cases" };

const HIGH_TILE = { key: "high", label: "High risk (AI)", means: "the risk model rated the screening High risk" } as const;

/** The filter tiles of each tab, in the order they are shown, after the tab's own "all" tile. `means` says what one counts. */
export const TILES: Record<CaseTab, ReadonlyArray<{ key: CaseTile; label: string; means: string }>> = {
  open: [
    { key: "assessment", label: "Detailed assessment pending", means: "the Detailed assessment is not submitted" },
    { key: "imaging", label: "Imaging pending", means: "imaging results are not all in, or the form is not submitted" },
    { key: "biopsy", label: "Biopsy pending", means: "a biopsy is advised or done, and no result is recorded" },
    { key: "clinician", label: "Clinician review pending", means: "the Clinician review is not submitted" },
    { key: "drafts", label: "Drafts in progress", means: "a form was started or changed, and not submitted" },
    HIGH_TILE,
  ],
  completed: [HIGH_TILE],
};

const MATCHES: Record<CaseTile, (c: BreastCase) => boolean> = {
  assessment: (c) => c.assessment !== "submitted",
  imaging: (c) => c.imaging === "not_started" || c.imaging === "results_pending" || c.imaging === "draft",
  biopsy: (c) => c.biopsyWait !== null || c.earlierBiopsy !== null,
  clinician: (c) => c.clinician !== "submitted",
  drafts: (c) => c.assessment === "draft" || c.clinician === "draft" || c.imagingDraft || c.unsent.length > 0,
  high: (c) => c.risk === HIGH_RISK,
};

export const tileCount = (cases: BreastCase[], tile: CaseTile): number => cases.filter(MATCHES[tile]).length;

/** One tab's rows under at most one tile and a Case ID search. */
export function filterCases(cases: BreastCase[], tile: CaseTile | null, search: string): BreastCase[] {
  const q = search.trim().toLowerCase();
  return cases.filter((c) => (!tile || MATCHES[tile](c)) && (!q || (c.caseId ?? "").toLowerCase().includes(q)));
}

/** What narrows the list: the tab, at most one tile, a hospital and a Case ID search ("" for none). */
export interface ListView {
  tab: CaseTab;
  tile: CaseTile | null;
  hospital: string;
  search: string;
}

const cases = (n: number, tab?: CaseTab): string => `${n}${tab ? ` ${tab}` : ""} case${n === 1 ? "" : "s"}`;
const tileOf = (tab: CaseTab, tile: CaseTile | null) => TILES[tab].find((t) => t.key === tile);

/** The line under the tiles: what the rows shown are, out of how many of the tab's cases at the chosen hospital. */
export function listLine({ tab, tile, hospital, search }: ListView, shown: number, of: number): string {
  const q = search.trim();
  const chosen = tileOf(tab, tile);
  if (!chosen && !hospital && !q) return "Select a tile to filter the list.";
  const parts = [`Showing ${shown} of ${cases(of, tab)}${hospital ? ` at ${hospital}` : ""}`];
  if (chosen) parts.push(`${chosen.label}: ${chosen.means}`);
  if (q) parts.push(`Case ID contains “${q}”`);
  return parts.join(" · ");
}

/**
 * What an empty list says, given every case of the user's area: which filter leaves it empty, and for a search,
 * where it would find the case. A search typed earlier stays in its box, and hid the one case a tile counted.
 */
export function emptyList(all: BreastCase[], { tab, tile, hospital, search }: ListView): { text: string; found: string | null } {
  const q = search.trim();
  const chosen = tileOf(tab, tile);
  const at = hospital ? ` at ${hospital}` : "";
  if (q) {
    const matches = filterCases(all, null, q);
    if (!matches.length) return { text: `No case matches Case ID “${q}”.`, found: null };
    const other: CaseTab = tab === "open" ? "completed" : "open";
    const here = matches.filter((c) => !hospital || c.hospital === hospital);
    const places: Array<[number, string]> = [
      [inTab(here, tab).length, `under ${ALL_TILE[tab]}`],
      [inTab(here, other).length, `under ${TAB_LABEL[other]}`],
      [matches.length, "at another hospital"],
    ];
    const [count, where] = places.find(([n]) => n > 0)!;
    return {
      text: `No case under ${chosen?.label ?? TAB_LABEL[tab]}${at} matches Case ID “${q}”.`,
      found: `It matches ${cases(count)} ${where}.`,
    };
  }
  if (chosen) return { text: `No case is under ${chosen.label}${at}.`, found: null };
  const here = hospital ? " at this hospital" : "";
  return { text: tab === "open" ? `No open case${here}.` : `No case${here} has been marked complete yet.`, found: null };
}

/** The "Next pending" column: what the case waits for, or that it is ready to be marked complete. */
export function nextText(c: BreastCase): string {
  if (settled(c)) return "Completed";
  if (c.nextPending) return c.nextPending.label;
  if (c.unsent.length) return "Changes not submitted";
  return c.earlierBiopsy ? "Earlier case: biopsy result" : "Nothing pending · ready to mark complete";
}

/** The number beside the module's name: open cases in the user's hospitals. */
export const openCount = (cases: BreastCase[]): number => inTab(cases, "open").length;
