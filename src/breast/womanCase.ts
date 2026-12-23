import { getEncounter, isScheduled, listEncounters } from "@/api/encounters";
import { getFormDef } from "@/api/formLayout";
import { getCatchmentLocations, type CatchmentLocationNode } from "@/api/impl";
import { http } from "@/auth/httpClient";
import { getSubject } from "@/api/subjects";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import { visitTypes } from "@/api/visitTypes";
import { ConceptRegistry, answersFromApi, type Answers, type ReadAnswers } from "@/forms/engine/answers";
import { allElements, type ElementDef, type FormDef } from "@/forms/engine/formDef";
import { evaluate, type FormView } from "@/forms/engine/formState";
import type { EarlierVisit, Subject } from "@/forms/engine/ruleRunner";
import type { PlaceOption } from "@/forms/screen/fields";
import { BREAST_OBS, BREAST_VISITS, CLINICIAN_FORM_KEYS, FORM_STATUS_OBS, type ClinicianFormKey } from "./breastConcepts";
import { earlierCases, formVisitFor, mayOpenCase, nextReferralAt, pathInArea, placeName, referredInArea, savedStatus, type EarlierCase } from "./breastList";
import { changedAnswers } from "./drafts";
import { unsentResults } from "./leaving";
import { placesFor, prefillPlaces, type AddressLevelType } from "./places";

type VisitKey = "screening" | ClinicianFormKey;

export interface WomanCase {
  screening: EncounterApiResponse;
  subject: SubjectApiResponse;
  forms: Record<VisitKey, FormDef>;
  visits: Record<VisitKey, EncounterApiResponse[]>;
  /** The saved visit of each clinician form that answers this screening, a draft or a submitted one, if there is one. */
  submitted: Record<ClinicianFormKey, EncounterApiResponse | null>;
  /** When she was next referred, which began another case, or null: this case's forms stop there (breastList.ts, formVisitFor). */
  nextReferralAt: string | null;
  /** Her earlier cases in the user's area that still need somebody, the newest first. */
  earlier: EarlierCase[];
  /** A visit of each clinician form that is booked and still open. */
  booked: Record<ClinicianFormKey, EncounterApiResponse | null>;
  /** She has been screened again since; the list shows that later screening. */
  newerScreening: boolean;
  /** The places a Location question of these forms offers. */
  placesOf: (element: ElementDef) => PlaceOption[];
  /** The hospital list could not be read, as against being empty. */
  placesFailed: boolean;
}

const KEYS: VisitKey[] = ["screening", ...CLINICIAN_FORM_KEYS];

interface PlaceData {
  nodes: CatchmentLocationNode[];
  types: AddressLevelType[];
}

/** The places in the clinician's area and the organisation's location types, or null if either read failed. */
async function placeData(): Promise<PlaceData | null> {
  try {
    const [{ nodes }, types] = await Promise.all([
      getCatchmentLocations(),
      http.get<AddressLevelType[]>("/web/addressLevelType").then((r) => r.data),
    ]);
    return { nodes, types };
  } catch {
    return null; // the form says the list could not be loaded; every other question still works
  }
}

/** The visit booked for a case and still open. For an earlier case, never one booked after her next referral. */
export const bookedVisitFor = (visits: EncounterApiResponse[], until: string | null): EncounterApiResponse | null =>
  visits.find((v) => isScheduled(v) && (until === null || v["Earliest scheduled date"]! < until)) ?? null;

/**
 * The assessment is submitted and no clinician visit came of it, booked or saved. The phone shows her as due by that
 * visit alone. One called off since the screening was somebody's decision, and an earlier case leaves it to the newer one.
 */
export const reviewUnbooked = ({ screening, submitted, booked, visits, nextReferralAt }: WomanCase): boolean =>
  nextReferralAt === null &&
  !!submitted.assessment &&
  savedStatus(submitted.assessment, FORM_STATUS_OBS.assessment) === "submitted" &&
  !submitted.clinician &&
  !booked.clinician &&
  !visits.clinician.some((v) => (v["Cancel date time"] ?? "") > screening["Encounter date time"]!);

/** Her visits of one form as Avni has them now, deleted ones left out. */
export async function visitsOf(subjectUuid: string, of: VisitKey): Promise<EncounterApiResponse[]> {
  // size must exceed any real per-woman count: the API pages by last change, not by date.
  const { content } = await listEncounters({ encounterType: BREAST_VISITS[of].name, subjectId: subjectUuid, size: 100 });
  // Avni answers a visit type it cannot resolve with visits of every type, so each list is checked.
  return content.filter((e) => !e.Voided && e["Encounter type"] === BREAST_VISITS[of].name);
}

/**
 * The date a form's rules run as of: the form's own, or now, and always after its screening. The rules read only the
 * visits before that date. With a screening whose date was corrected to a later one they would miss its answers, hide
 * the questions that depend on them, and an update would then clear those answers in Avni.
 */
export function rulesDate(screening: EncounterApiResponse, visit: EncounterApiResponse | null, now: Date): Date {
  const own = visit?.["Encounter date time"] ? new Date(visit["Encounter date time"]) : now;
  const afterScreening = new Date(Date.parse(screening["Encounter date time"]!) + 1);
  return own > afterScreening ? own : afterScreening;
}

/** The case is referred to a hospital outside the user's area (or to none): it is not hers to open. */
export class OutsideArea extends Error {}

export async function loadWomanCase(screeningUuid: string): Promise<WomanCase> {
  // Her area is read with the screening and before anything else of the woman's. If it cannot be
  // read the load fails, as the list's does, so that nothing outside it is shown by mistake.
  const needed = KEYS.map((k) => BREAST_VISITS[k].name);
  const [screening, catchment, types] = await Promise.all([getEncounter(screeningUuid), getCatchmentLocations(), visitTypes(needed)]);
  if (screening["Encounter type"] !== BREAST_VISITS.screening.name) {
    throw new Error("This is not a Breast Cancer Screening.");
  }
  if (!referredInArea(screening.observations, catchment.nodes)) throw new OutsideArea();
  const missing = needed.filter((name) => !types.has(name));
  if (missing.length) {
    throw new Error(
      `${missing.map((name) => `"${name}"`).join(" and ")} ${missing.length === 1 ? "is" : "are"} not set up in Avni for this organisation. Ask your administrator to add ${missing.length === 1 ? "it" : "them"}.`,
    );
  }
  // Her screenings are read next, and nothing else of hers until the check passes: a woman screened
  // again and referred elsewhere is the other hospital's case now (mayOpenCase).
  const subjectUuid = screening["Subject ID"];
  if (!mayOpenCase(screening, await visitsOf(subjectUuid, "screening"), catchment.nodes)) throw new OutsideArea();
  const [subject, places, ...rest] = await Promise.all([
    getSubject(subjectUuid),
    placeData(),
    ...KEYS.map((k) => getFormDef(BREAST_VISITS[k].formUuid)),
    ...KEYS.map((k) => visitsOf(subjectUuid, k)),
  ]);
  const defs = rest.slice(0, KEYS.length) as FormDef[];
  const lists = rest.slice(KEYS.length) as EncounterApiResponse[][];
  const byKey = <T,>(values: T[]) => Object.fromEntries(KEYS.map((k, i) => [k, values[i]])) as Record<VisitKey, T>;
  const forms = byKey(defs);
  const visits = byKey(lists);
  const each = <T,>(of: (k: ClinicianFormKey) => T) =>
    Object.fromEntries(CLINICIAN_FORM_KEYS.map((k) => [k, of(k)])) as Record<ClinicianFormKey, T>;
  const until = nextReferralAt(screening, visits.screening);
  return {
    screening,
    subject,
    forms,
    visits,
    submitted: each((k) => formVisitFor(screening, visits[k], visits.screening)),
    booked: each((k) => bookedVisitFor(visits[k], until)),
    nextReferralAt: until,
    earlier: earlierCases(screening, visits.screening, visits.imaging, visits.clinician).filter((e) => pathInArea(e.facilityPath, catchment.nodes)),
    newerScreening: visits.screening.some(
      (s) => s["Encounter date time"] != null && s["Encounter date time"] > screening["Encounter date time"]!,
    ),
    placesOf: (element) => (places ? placesFor(element.concept, places.nodes, places.types) : []),
    placesFailed: places === null,
  };
}

/**
 * Whether the screening or any of the three saved forms differs from what a page holds: saved again, newly there, or
 * gone. Mark case complete checks this on a fresh read, so a colleague's later save (a biopsy marked as advised, say)
 * or a health worker's correction, which can change the risk, is never completed over.
 */
export function changedSince(opened: Pick<WomanCase, "screening" | "submitted">, now: Pick<WomanCase, "screening" | "submitted">): boolean {
  const version = (v: EncounterApiResponse | null) => (v ? `${v.ID}|${v.audit?.["Last modified at"] ?? ""}` : "");
  return version(opened.screening) !== version(now.screening) || CLINICIAN_FORM_KEYS.some((k) => version(opened.submitted[k]) !== version(now.submitted[k]));
}

/** The form a case would show without the one it shows now: what that one stands before, and what comes back once it is discarded. */
export function formBehind({ screening, visits, submitted }: Pick<WomanCase, "screening" | "visits" | "submitted">, form: ClinicianFormKey): EncounterApiResponse | null {
  const shown = submitted[form];
  return shown && formVisitFor(screening, visits[form].filter((v) => v.ID !== shown.ID), visits.screening);
}

/** The case with one form's visit as Avni now holds it: a draft just saved, on the visit booked for it or a new one. */
export function withSaved(woman: WomanCase, form: ClinicianFormKey, visit: EncounterApiResponse): WomanCase {
  return {
    ...woman,
    visits: { ...woman.visits, [form]: [...woman.visits[form].filter((v) => v.ID !== visit.ID), visit] },
    submitted: { ...woman.submitted, [form]: visit },
    booked: { ...woman.booked, [form]: woman.booked[form]?.ID === visit.ID ? null : woman.booked[form] },
  };
}

/**
 * The case as Avni now holds it, but for the form being filled in, which stays as the page opened it: its answers
 * are on the screen, and a newer copy taken in unseen would let this page save over a colleague's change.
 */
export function withFresh(opened: WomanCase, now: WomanCase, keep: ClinicianFormKey): WomanCase {
  return {
    ...opened,
    visits: { ...now.visits, [keep]: opened.visits[keep] },
    submitted: { ...now.submitted, [keep]: opened.submitted[keep] },
    booked: { ...now.booked, [keep]: opened.booked[keep] },
    newerScreening: now.newerScreening,
    nextReferralAt: now.nextReferralAt,
    earlier: now.earlier,
  };
}

export function registryOf(woman: WomanCase): ConceptRegistry {
  return KEYS.reduce((r, k) => r.add(woman.forms[k]), new ConceptRegistry());
}

/**
 * The woman as the form rules see her: who she is, and her completed breast visits with their answers. Rules ask for
 * "the latest answer in any visit", so on an earlier case the visits since her next referral are left out: a later
 * screening's answers would hide questions here, and an update would then clear them.
 */
export function ruleSubject(woman: WomanCase, registry: ConceptRegistry): Subject {
  const obs = woman.subject.observations ?? {};
  const earlier: EarlierVisit[] = KEYS.flatMap((k) =>
    woman.visits[k]
      .filter((v) => v["Encounter date time"] != null && (woman.nextReferralAt === null || v["Encounter date time"] < woman.nextReferralAt))
      .map((v) => ({
        uuid: v.ID,
        encounterType: v["Encounter type"],
        encounterDateTime: v["Encounter date time"],
        cancelDateTime: v["Cancel date time"],
        answers: answersFromApi(v.observations ?? {}, registry).answers,
        concepts: allElements(woman.forms[k]).map((e) => e.concept),
      })),
  );
  return {
    uuid: woman.subject.ID,
    gender: typeof obs["Gender"] === "string" ? (obs["Gender"] as string) : null,
    dateOfBirth: typeof obs["Date of birth"] === "string" ? (obs["Date of birth"] as string) : null,
    earlier,
  };
}

/** A submitted visit's answers, as the form screen takes them, with what could not be read in full. */
export function visitAnswers(visit: EncounterApiResponse | null, registry: ConceptRegistry): ReadAnswers {
  return visit ? answersFromApi(visit.observations ?? {}, registry) : { answers: {}, unmapped: new Set() };
}

/**
 * Answers with the form's hospital question filled in where her area or the referral settles it (places.ts), while the
 * form was never saved. On a saved one the question stays open: what the page filled in would pass for the user's change.
 */
export const withHospital = (woman: WomanCase, form: ClinicianFormKey, answers: Answers): Answers =>
  woman.submitted[form]
    ? answers
    : prefillPlaces(allElements(woman.forms[form]), woman.placesOf, answers, placeName(woman.screening.observations?.[BREAST_OBS.facility]));

const opened = new WeakMap<WomanCase, Partial<Record<ClinicianFormKey, FormView>>>();

/**
 * A form as the page opens it, with nothing changed yet: the saved answers, read by the form's rules as they stand
 * today, or a form never saved. What the clinician changes is judged against this. Every reading of the case and
 * every save makes a new WomanCase, so it is worked out once for each.
 */
export function openedView(woman: WomanCase, form: ClinicianFormKey): FormView {
  const views = opened.get(woman) ?? {};
  opened.set(woman, views);
  const visit = woman.submitted[form];
  return (views[form] ??= viewOf(woman, form, visit ? visitAnswers(visit, registryOf(woman)).answers : withHospital(woman, form, {})));
}

/** What Avni holds of a form, read the same way; null for one never saved. */
export const savedView = (woman: WomanCase, form: ClinicianFormKey): FormView | null => (woman.submitted[form] ? openedView(woman, form) : null);

/** These answers to a form, read by its rules as they stand today. */
export function viewOf(woman: WomanCase, form: ClinicianFormKey, answers: Answers): FormView {
  const visit = woman.submitted[form];
  return evaluate(woman.forms[form], answers, ruleSubject(woman, registryOf(woman)), {
    uuid: visit?.ID ?? `new-${form}`,
    encounterType: BREAST_VISITS[form].name,
    encounterDateTime: rulesDate(woman.screening, visit, new Date()),
  });
}

/** Answers with a hospital as its name, the way Avni gives it back: a picked one is an id. */
function withPlaceNames(woman: WomanCase, form: ClinicianFormKey, answers: Answers): Answers {
  const named = { ...answers };
  for (const e of allElements(woman.forms[form]).filter((e) => e.concept.dataType === "Location")) {
    const picked = woman.placesOf(e).find((p) => p.uuid === answers[e.concept.uuid]);
    if (picked) named[e.concept.uuid] = picked.name;
  }
  return named;
}

/** The questions that two sets of answers to a form answer in another way. */
export const changedBetween = (woman: WomanCase, form: ClinicianFormKey, a: Answers, b: Answers): string[] =>
  changedAnswers(withPlaceNames(woman, form, a), withPlaceNames(woman, form, b));

/** The questions whose answers are others than the form was opened with. `of`: those that count, or all the screen holds. */
export const changedOn = (woman: WomanCase, form: ClinicianFormKey, view: FormView, of: "answers" | "kept"): string[] =>
  changedBetween(woman, form, view[of], openedView(woman, form)[of]);

/**
 * Whether a form as it stands holds nothing that is only on this page or in this browser: no answer differs from the
 * saved ones, and no result or file waits under a question that is hidden now. `sent`: its answers were just saved,
 * however Avni words them.
 */
export const allInAvni = (woman: WomanCase, form: ClinicianFormKey, view: FormView, sent = false): boolean =>
  (sent || !changedOn(woman, form, view, "answers").length) && !unsentResults(woman.forms[form], view, savedView(woman, form));
