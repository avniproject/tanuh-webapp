import type { CatchmentLocationNode } from "@/api/impl";
import type { EncounterApiResponse } from "@/api/types";
import {
  BREAST_OBS,
  BREAST_VISITS,
  CASE_OBS,
  CLINICIAN_FORMS,
  CLINICIAN_FORM_KEYS,
  FORM_DRAFT,
  FORM_STATUS_OBS,
  HIGH_RISK,
  LOW_RISK,
  answersScreening,
  isDiscarded,
  isFormReference,
  type ClinicianFormKey,
} from "./breastConcepts";
import { codedAnswerName } from "@/constants/tanuhConcepts";
import { draftMark, restorableDraft, type Draft } from "./drafts";
import {
  BIOPSY_WAIT_WORDS,
  biopsyResultIn,
  biopsyWait,
  caseComplete,
  caseProgress,
  diagnosisToCheck,
  imagingRecorded,
  imagingResultIn,
  markedComplete,
  nextPending,
  raisedBirads,
  recallAdvised,
  type BiopsyWait,
  type Observations,
  type ProgressItem,
} from "./imaging";

export type FormStatus = "not_started" | "draft" | "submitted";
export type ReferralReason = "Red-flag symptom" | "AI high risk" | "FLW decision";

/** What an earlier case still needs: a biopsy, the rest of its results, somebody to review them, or to be marked complete. */
export type EarlierNeed = BiopsyWait | "result_to_review" | "imaging_to_finish" | "imaging_to_review" | "to_close" | "reopened";

/** An earlier case of a woman who was referred again since, on which somebody still has something to do. */
export interface EarlierCase {
  screeningUuid: string;
  caseId: string | null;
  needs: EarlierNeed;
  hospital: string | null;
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
  /** Where the Imaging & reports step stands, a pending biopsy apart (imagingWords). */
  imaging: ImagingStatus;
  /** The imaging step was saved as a draft, also while its results are pending. */
  imagingDraft: boolean;
  /** The clinician assessment has not been started and cannot be submitted yet: imaging results are not in. */
  clinicianWaitsForImaging: boolean;
  /** What the case waits for of a biopsy that was advised or done, or null: what Biopsy pending counts (imaging.ts). */
  biopsyWait: BiopsyWait | null;
  /** Everything the case needs, in order, and the first of them still waited for. */
  progress: ProgressItem[];
  nextPending: ProgressItem | null;
  /** Nothing is pending, but a biopsy result is in under a final diagnosis that still advises a biopsy (imaging.ts). */
  diagnosisToCheck: boolean;
  /**
   * Forms with changes made in this browser that Avni does not have and the form's own status does not show: to a submitted
   * form, to a draft whose automatic save has not got through, or kept out by somebody else's save (aside.ts).
   */
  unsent: ClinicianFormKey[];
  /** The list has one row per woman, from her newest referral; her cases before it stay in sight here while they need somebody, the newest first. */
  earlier: EarlierCase[];
  /** Someone pressed "Mark case complete", and no biopsy or recall is pending since. */
  completed: boolean;
}

export type ImagingStatus = "not_started" | "results_pending" | "draft" | "submitted";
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

/** A case goes by its screening's own number, as the oral screens' Case ID; none is recorded on some. */
export const caseIdOf = (screening: EncounterApiResponse): string | null => text(screening.observations?.[BREAST_OBS.encounterId]);

/** The hospital a screening refers to: the picked place, else the name typed in. */
const hospitalOf = (obs: Record<string, unknown>): string | null => placeName(obs[BREAST_OBS.facility]) ?? text(obs[BREAST_OBS.otherFacility]);

function subjectId(screening: EncounterApiResponse): string {
  const encounterId = caseIdOf(screening);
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
 * The form visit that answers a screening: a completed one that belongs to it. A form names its screening in its
 * External ID (submit.ts) and goes by that alone while that screening is one of her cases, so a corrected screening
 * date loses nothing. Any other form goes by its date, from this screening up to her next referral, which starts
 * another case: one saved without a reference, or for a screening that was deleted since or no longer refers her. A
 * draft that was discarded belongs to none (isEmptied).
 *
 * That leaves some cases with two forms of a kind, and only one of them is seen: the one that weighs more (weight), so
 * that a biopsy that is waited for and a high BI-RADS stay in sight. `open`: the form a page works on stays the form,
 * whatever is taken off it there, until another one is submitted.
 */
export function formVisitFor(
  screening: EncounterApiResponse,
  visits: EncounterApiResponse[],
  screenings: readonly EncounterApiResponse[],
  open?: string,
): EncounterApiResponse | null {
  const from = screening["Encounter date time"]!;
  const until = nextReferralAt(screening, screenings);
  const cases = referralsOf(screening["Subject ID"], screenings);
  const belongs = (v: EncounterApiResponse): boolean => {
    const reference = v["External ID"];
    if (isEmptied(v)) return false;
    if (answersScreening(reference, screening.ID)) return true;
    if (isFormReference(reference) && cases.some((s) => answersScreening(reference, s.ID))) return false;
    const at = v["Encounter date time"]!;
    return at >= from && (until === null || at < until);
  };
  const own = visits.filter((v) => v["Subject ID"] === screening["Subject ID"] && done(v) && belongs(v));
  if (own.length < 2) return own[0] ?? null;
  const heaviest = Math.max(...own.map((v) => weight(v, own)));
  const first = own.filter((v) => weight(v, own) === heaviest);
  const named = first.filter((v) => isDraft(v) && answersScreening(v["External ID"], screening.ID));
  // With results on both, the last save counts: the form somebody has just saved must not give way to the other one.
  const shown = reached(first[0]) ? first.reduce(savedLast) : (named.length ? named : first).reduce(newer);
  const worked = own.find((v) => v.ID === open);
  return worked && (isDraft(shown) || !savedAfter(shown, worked)) ? worked : shown;
}

/**
 * What decides between two forms of a kind on one case, the weightiest first: what it asks for, that it is submitted,
 * and how far it has come. Forms other than Imaging & reports ask for nothing and have come no way, so of those a
 * submitted one is taken before a draft.
 */
const weight = (v: EncounterApiResponse, own: readonly EncounterApiResponse[]): number => 100 * asks(v, own) + (isDraft(v) ? 0 : 10) + reached(v);

/** A biopsy that is waited for, before any BI-RADS from 3 up. A biopsy result saved since on the other form ends the wait. */
function asks(v: EncounterApiResponse, own: readonly EncounterApiResponse[]): number {
  const obs = v.observations ?? {};
  const waits = biopsyWait(obs, {}) && !own.some((o) => biopsyResultIn(o.observations ?? {}) && savedAfter(o, v));
  return waits ? 10 : raisedBirads(obs);
}

/** How far Imaging & reports has come: nothing yet, a result, a biopsy that is waited for, its result. */
const reached = ({ observations = {} }: EncounterApiResponse): number =>
  biopsyResultIn(observations) ? 3 : biopsyWait(observations, {}) ? 2 : imagingResultIn(observations) ? 1 : 0;

const savedAt = (v: EncounterApiResponse): string => v.audit?.["Last modified at"] ?? "";
const savedAfter = (a: EncounterApiResponse, b: EncounterApiResponse): boolean => savedAt(a) > savedAt(b);
const savedLast = (a: EncounterApiResponse, b: EncounterApiResponse): EncounterApiResponse => (savedAt(a) === savedAt(b) ? newer(a, b) : savedAfter(a, b) ? a : b);

/** Each kind of form says under a name of its own whether it is a draft. */
const isDraft = (v: EncounterApiResponse): boolean => Object.values(FORM_STATUS_OBS).some((name) => savedStatus(v, name) === "draft");

const STATUS_NAMES: readonly string[] = Object.values(FORM_STATUS_OBS);

/**
 * Whether a visit is as discarding leaves it (discard.ts): marked, with nothing on it but its number and that it is a
 * draft. The phone, and a page of the release before, show it as an empty draft: once somebody has filled it in there,
 * what they entered has to be seen.
 */
export const isEmptied = (v: EncounterApiResponse): boolean =>
  isDiscarded(v["External ID"]) &&
  Object.entries(v.observations ?? {}).every(
    ([name, value]) => value == null || name === BREAST_OBS.encounterId || (STATUS_NAMES.includes(name) && savedStatus(v, name) === "draft"),
  );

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

/**
 * What an earlier case still needs, or null. A biopsy that is awaited; its result, until a clinician has reviewed it and
 * marked the case complete; imaging results no clinician has reviewed, also while some are still to come; or a last look,
 * when it was opened again after it was marked complete. Nothing else holds it: with only a Detailed assessment done the
 * newer case starts again from there, and a woman advised to come back for a recall has come back.
 */
function earlierNeed(imaging: Observations, review: EncounterApiResponse | null): EarlierNeed | null {
  const reviewObs = review?.observations ?? {};
  const wait = biopsyWait(imaging, reviewObs);
  if (wait) return wait;
  const reviewed = !!review && savedStatus(review, FORM_STATUS_OBS.clinician) === "submitted";
  if (biopsyResultIn(imaging)) return !reviewed ? "result_to_review" : markedComplete(reviewObs) ? null : "to_close";
  if (!reviewed) return !imagingResultIn(imaging) ? null : imagingRecorded(imaging) ? "imaging_to_review" : "imaging_to_finish";
  return reviewObs[CASE_OBS.completedOn] && !markedComplete(reviewObs) && !recallAdvised(reviewObs) ? "reopened" : null;
}

/** Her cases before this one that still need somebody, the newest first. */
export function earlierCases(
  screening: EncounterApiResponse,
  screenings: readonly EncounterApiResponse[],
  imagingVisits: EncounterApiResponse[],
  reviews: EncounterApiResponse[],
): EarlierCase[] {
  return referralsOf(screening["Subject ID"], screenings)
    .filter((s) => s["Encounter date time"]! < screening["Encounter date time"]!)
    .reverse()
    .flatMap((s) => {
      const needs = earlierNeed(formVisitFor(s, imagingVisits, screenings)?.observations ?? {}, formVisitFor(s, reviews, screenings));
      if (!needs) return [];
      const obs = s.observations ?? {};
      return [
        { screeningUuid: s.ID, caseId: caseIdOf(s), needs, hospital: hospitalOf(obs), facilityPath: placePath(obs[BREAST_OBS.facility]) },
      ];
    });
}

/** A saved form is a draft only when it says so; one saved before drafts were kept in Avni says nothing. */
export function savedStatus(visit: EncounterApiResponse, statusName: string): FormStatus {
  const raw = visit.observations?.[statusName];
  return (Array.isArray(raw) ? raw[0] : raw) === FORM_DRAFT ? "draft" : "submitted";
}

/** `step`: where the form itself stands, a draft kept only in this browser included. */
const imagingStatus = (visit: EncounterApiResponse | null, step: FormStatus): ImagingStatus =>
  visit && !imagingRecorded(visit.observations ?? {}) ? "results_pending" : step;

const IMAGING_WORDS: Record<ImagingStatus, { label: string; tooltip: string }> = {
  not_started: { label: "Not started", tooltip: "No imaging has been recorded." },
  results_pending: { label: "Results pending", tooltip: "Imaging results are not all recorded." },
  draft: { label: "Draft", tooltip: "Started and not yet submitted." },
  submitted: { label: "Submitted", tooltip: "Imaging and reports have been submitted." },
};

const BIOPSY_TIP: Record<BiopsyWait, string> = {
  to_be_done: "A biopsy is advised and not yet done.",
  result_awaited: "The biopsy is done and its result is awaited.",
  result_to_enter: "Biopsy status says the result is available, but no result is entered.",
  advised_in_review: "The final diagnosis advises a biopsy. Biopsy status in Imaging & reports does not say so yet.",
};

interface ImagingWords {
  /** Short ones, one under the other: a longer label pushes the table's last column, with Review, off a laptop's screen. */
  pills: Array<{ state: ImagingStatus | "biopsy_pending"; label: string; tooltip: string }>;
  /** What a pending biopsy waits for. */
  waits: string | null;
}

/** The list's Imaging column. On a form that is not finished, a pending biopsy comes second: the form still has to be submitted. */
export function imagingWords(status: ImagingStatus, biopsy: BiopsyWait | null): ImagingWords {
  const form = { state: status, ...IMAGING_WORDS[status] };
  if (!biopsy) return { pills: [form], waits: null };
  const pending = { state: "biopsy_pending" as const, label: "Biopsy pending", tooltip: BIOPSY_TIP[biopsy] };
  return { pills: status === "submitted" ? [pending] : [form, pending], waits: BIOPSY_WAIT_WORDS[biopsy] };
}

/** What is entered on a draft is in Avni within a minute (autosave.ts). A copy still here after this has not got through, and nothing may be sending it any more. */
const GOES_WITHIN_MS = 2 * 60_000;

/**
 * The breast worklist: every woman by her newest completed screening that refers her, newest first
 * (a later screening that does not refer her does not take her off the list). Each
 * screening has its own forms (formVisitFor), so a woman referred again starts afresh. `drafts` are the copies kept in this
 * browser and `asides` what is set aside here, both by mark (drafts.ts, keptDrafts; asideStore.ts, asideMarks).
 */
export function buildBreastCases(
  screenings: EncounterApiResponse[],
  riskAssessments: EncounterApiResponse[],
  clinicianAssessments: EncounterApiResponse[],
  drafts: ReadonlyMap<string, Draft>,
  imagingVisits: EncounterApiResponse[] = [],
  asides: { has(mark: string): boolean } = new Set<string>(),
  now = Date.now(),
): BreastCase[] {
  // Each woman's own visits, so that a long list is not searched through again for every row.
  const [hers, ...forms] = [screenings.filter(refers), riskAssessments, imagingVisits, clinicianAssessments].map(bySubject);
  return [...hers.values()]
    .map((referrals) => referrals.reduce<EncounterApiResponse | null>(newer, null)!)
    .sort((a, b) => b["Encounter date time"]!.localeCompare(a["Encounter date time"]!))
    .map((s) => {
      const [assessments, imaging, reviews] = forms.map((visits) => visits.get(s["Subject ID"]) ?? []);
      const referrals = hers.get(s["Subject ID"])!;
      const obs = s.observations ?? {};
      const age = obs[BREAST_OBS.age];
      const saved: Record<ClinicianFormKey, EncounterApiResponse | null> = {
        assessment: formVisitFor(s, assessments, referrals),
        imaging: formVisitFor(s, imaging, referrals),
        clinician: formVisitFor(s, reviews, referrals),
      };
      // A copy here counts as the form while the case page would draw the form from it. Once somebody else has saved the form, its changes wait beside it.
      const copyOf = (k: ClinicianFormKey): Draft | null => drafts.get(draftMark(s.ID, k)) ?? null;
      const keptHere = (k: ClinicianFormKey): boolean => restorableDraft(copyOf(k), saved[k]) !== null;
      const keptOut = (k: ClinicianFormKey): boolean => asides.has(draftMark(s.ID, k)) || (copyOf(k) !== null && !keptHere(k));
      // A review is sent only when it is submitted.
      const stuck = (k: ClinicianFormKey): boolean => k !== "clinician" && keptHere(k) && now - Date.parse(copyOf(k)!.savedAt) > GOES_WITHIN_MS;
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
      const completed = caseComplete(imagingObs, reviewObs);
      return {
        screeningUuid: s.ID,
        subjectUuid: s["Subject ID"],
        subjectId: subjectId(s),
        caseId: caseIdOf(s),
        screenedOn: s["Encounter date time"]!,
        age: typeof age === "number" ? age : null,
        risk: riskClassOf(obs),
        hospital: hospitalOf(obs),
        facilityPath: placePath(obs[BREAST_OBS.facility]),
        reason: reasonOf(obs),
        assessment: steps.assessment,
        clinician: steps.clinician,
        imaging: imagingStatus(saved.imaging, steps.imaging),
        imagingDraft: steps.imaging === "draft",
        clinicianWaitsForImaging: steps.clinician === "not_started" && !imagingRecorded(imagingObs),
        biopsyWait: biopsy,
        progress,
        nextPending: nextPending(progress),
        diagnosisToCheck: !completed && diagnosisToCheck(imagingObs, reviewObs),
        unsent: CLINICIAN_FORM_KEYS.filter((k) => keptOut(k) || stuck(k) || (steps[k] === "submitted" && keptHere(k))),
        earlier: earlierCases(s, referrals, imaging, reviews),
        completed,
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
  return cases.filter((c) => inArea(c.facilityPath)).map((c) => ({ ...c, earlier: c.earlier.filter((e) => inArea(e.facilityPath)) }));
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

/** Every hospital the list has work at, an earlier case's included. */
export const hospitalsIn = (cases: BreastCase[]): string[] =>
  [...new Set(cases.flatMap((c) => [c.hospital, ...c.earlier.map((e) => e.hospital)]).filter((h): h is string => !!h))].sort();

const isAt = (of: { hospital: string | null }, hospital: string): boolean => !hospital || of.hospital === hospital;

/** The women with a case at a hospital, the newest one or an earlier one that still needs somebody there; all of them for "". */
export const atHospital = (cases: BreastCase[], hospital: string): BreastCase[] =>
  cases.filter((c) => isAt(c, hospital) || c.earlier.some((e) => isAt(e, hospital)));

/** Nothing is left to do for her: the case is complete, and no earlier one of hers needs anybody. */
const settled = (c: BreastCase): boolean => c.completed && !c.earlier.length;

export const inTab = (cases: BreastCase[], tab: CaseTab): BreastCase[] => cases.filter((c) => (tab === "completed") === settled(c));

export const TAB_LABEL: Record<CaseTab, string> = { open: "Open cases", completed: "Completed cases" };
/** Each tab's first tile, which filters nothing. */
export const ALL_TILE: Record<CaseTab, string> = { open: "All open cases", completed: "Completed cases" };

const HIGH_TILE = { key: "high", label: "High risk (AI)" } as const;

/** The filter tiles of each tab, in the order they are shown, after the tab's own "all" tile. */
export const TILES: Record<CaseTab, ReadonlyArray<{ key: CaseTile; label: string }>> = {
  open: [
    { key: "assessment", label: "Detailed assessment pending" },
    { key: "imaging", label: "Imaging pending" },
    { key: "biopsy", label: "Biopsy pending" },
    { key: "clinician", label: "Clinician review pending" },
    { key: "drafts", label: "Drafts in progress" },
    HIGH_TILE,
  ],
  completed: [HIGH_TILE],
};

const MATCHES: Record<CaseTile, (c: BreastCase) => boolean> = {
  assessment: (c) => c.assessment !== "submitted",
  imaging: (c) => c.imaging !== "submitted",
  biopsy: (c) => c.biopsyWait !== null,
  clinician: (c) => c.clinician !== "submitted",
  drafts: (c) => c.assessment === "draft" || c.clinician === "draft" || c.imagingDraft || c.unsent.length > 0,
  high: (c) => c.risk === HIGH_RISK,
};

/** What a row says of an earlier case by what it needs, and the tile it counts under: none, once it only has to be marked complete. */
const EARLIER: Record<EarlierNeed, { tile: CaseTile | null; words: string }> = {
  to_be_done: { tile: "biopsy", words: `biopsy ${BIOPSY_WAIT_WORDS.to_be_done}` },
  result_awaited: { tile: "biopsy", words: `biopsy ${BIOPSY_WAIT_WORDS.result_awaited}` },
  result_to_enter: { tile: "biopsy", words: `biopsy ${BIOPSY_WAIT_WORDS.result_to_enter}` },
  advised_in_review: { tile: "biopsy", words: `biopsy ${BIOPSY_WAIT_WORDS.advised_in_review}` },
  result_to_review: { tile: "clinician", words: "biopsy result not reviewed" },
  imaging_to_finish: { tile: "imaging", words: "imaging results not all in" },
  imaging_to_review: { tile: "clinician", words: "imaging results not reviewed" },
  to_close: { tile: null, words: "biopsy result in, not marked complete" },
  reopened: { tile: null, words: "opened again, final diagnosis to check" },
};
/** What the "Next pending" column asks for on an earlier case, by its tile. */
const EARLIER_NEXT: Partial<Record<CaseTile, string>> = { imaging: "imaging results", biopsy: "biopsy result", clinician: "clinician review" };

/** With a hospital chosen, each case of hers counts for the work that is at that hospital. */
const isUnder = (c: BreastCase, tile: CaseTile, hospital: string): boolean =>
  (isAt(c, hospital) && MATCHES[tile](c)) || c.earlier.some((e) => isAt(e, hospital) && EARLIER[e.needs].tile === tile);

export const tileCount = (cases: BreastCase[], tile: CaseTile, hospital = ""): number => cases.filter((c) => isUnder(c, tile, hospital)).length;

/** One tab's rows under at most one tile and a Case ID search, which finds an earlier case that needs somebody too. */
export function filterCases(cases: BreastCase[], tile: CaseTile | null, search: string, hospital = ""): BreastCase[] {
  const q = search.trim().toLowerCase();
  const found = (c: BreastCase): boolean => [c, ...c.earlier].some(({ caseId }) => (caseId ?? "").toLowerCase().includes(q));
  return cases.filter((c) => (!tile || isUnder(c, tile, hospital)) && (!q || found(c)));
}

/** What narrows the list: the tab, at most one tile, a hospital and a Case ID search ("" for none). */
export interface ListView {
  tab: CaseTab;
  tile: CaseTile | null;
  hospital: string;
  search: string;
}

const cases = (n: number): string => `${n} case${n === 1 ? "" : "s"}`;
const tileOf = (tab: CaseTab, tile: CaseTile | null) => TILES[tab].find((t) => t.key === tile);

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
    // A case can be referred to another area, or be an earlier one that needs nobody: the list holds neither.
    if (!matches.length) return { text: `No case on your list matches Case ID “${q}”.`, found: null };
    const other: CaseTab = tab === "open" ? "completed" : "open";
    const here = atHospital(matches, hospital);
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
  return { text: `No ${tab} case${here}.`, found: null };
}

/** Which earlier case a row speaks of, where it is when that is another hospital, and what it needs. */
export const earlierLine = ({ caseId, hospital, needs }: EarlierCase, ofRow: string | null): string =>
  `Earlier case${caseId ? ` ${caseId}` : ""}${hospital && hospital !== ofRow ? ` at ${hospital}` : ""}: ${EARLIER[needs].words}`;

/** The "Next pending" column: what the case waits for, then what an earlier one does, or that it is ready to be marked complete. */
export function nextText(c: BreastCase): string {
  if (settled(c)) return "Completed";
  if (c.nextPending) return c.nextPending.label;
  if (c.unsent.length) return "Unsent changes";
  if (c.diagnosisToCheck) return "Biopsy result in · check the final diagnosis";
  if (!c.earlier.length) return "Nothing pending · ready to mark complete";
  const { tile } = EARLIER[c.earlier[0].needs];
  return `Earlier case: ${(tile && EARLIER_NEXT[tile]) ?? "check and mark complete"}`;
}

/** What the mark "Unsent changes" says when it is pointed at. In the table it stands for one form, on a phone's card for all of the case. */
export function unsentNote(forms: ClinicianFormKey[]): string {
  const changed = `${forms.map((form) => CLINICIAN_FORMS[form].title).join(" and ")} ${forms.length === 1 ? "was" : "were"} changed`;
  const open = forms.length === 1 ? "Open that form" : "Open each of them";
  return `${changed} in this browser, and not all of it is in Avni. ${open}: answers that were not saved are listed at the top. The others are sent by themselves, or when you press Submit or Update.`;
}

/** The number beside the module's name: open cases in the user's hospitals. */
export const openCount = (cases: BreastCase[]): number => inTab(cases, "open").length;
