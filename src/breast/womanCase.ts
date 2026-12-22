import { getEncounter, isScheduled, listEncounters } from "@/api/encounters";
import { getFormDef } from "@/api/formLayout";
import { getCatchmentLocations, type CatchmentLocationNode } from "@/api/impl";
import { http } from "@/auth/httpClient";
import { getSubject } from "@/api/subjects";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import { ConceptRegistry, answersFromApi, type ReadAnswers } from "@/forms/engine/answers";
import { allElements, type ElementDef, type FormDef } from "@/forms/engine/formDef";
import type { EarlierVisit, Subject } from "@/forms/engine/ruleRunner";
import type { PlaceOption } from "@/forms/screen/fields";
import { BREAST_VISITS, CLINICIAN_FORM_KEYS, type ClinicianFormKey } from "./breastConcepts";
import { earlierBiopsy, formVisitFor, mayOpenCase, nextReferralAt, pathInArea, referredInArea, type EarlierCase } from "./breastList";
import { placesFor, type AddressLevelType } from "./places";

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
  /** An earlier case of hers in the user's area that still waits for a biopsy. */
  earlierBiopsy: EarlierCase | null;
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

/** The case is referred to a hospital outside the user's area (or to none): it is not hers to open. */
export class OutsideArea extends Error {}

export async function loadWomanCase(screeningUuid: string): Promise<WomanCase> {
  // Her area is read with the screening and before anything else of the woman's. If it cannot be
  // read the load fails, as the list's does, so that nothing outside it is shown by mistake.
  const [screening, catchment] = await Promise.all([getEncounter(screeningUuid), getCatchmentLocations()]);
  if (screening["Encounter type"] !== BREAST_VISITS.screening.name) {
    throw new Error("This is not a Breast Cancer Screening.");
  }
  if (!referredInArea(screening.observations, catchment.nodes)) throw new OutsideArea();
  // Her screenings are read next, and nothing else of hers until the check passes: a woman screened
  // again and referred elsewhere is the other hospital's case now (mayOpenCase).
  const hers = await listEncounters({ encounterType: BREAST_VISITS.screening.name, subjectId: screening["Subject ID"], size: 100 });
  const screenings = hers.content.filter((e) => e["Encounter type"] === BREAST_VISITS.screening.name);
  if (!mayOpenCase(screening, screenings, catchment.nodes)) throw new OutsideArea();
  const subjectUuid = screening["Subject ID"];
  const [subject, places, ...rest] = await Promise.all([
    getSubject(subjectUuid),
    placeData(),
    ...KEYS.map((k) => getFormDef(BREAST_VISITS[k].formUuid)),
    // size must exceed any real per-woman count: the API pages by last change, not by date.
    ...KEYS.map((k) => listEncounters({ encounterType: BREAST_VISITS[k].name, subjectId: subjectUuid, size: 100 })),
  ]);
  const defs = rest.slice(0, KEYS.length) as FormDef[];
  const lists = (rest.slice(KEYS.length) as Array<{ content: EncounterApiResponse[] }>).map((p, i) =>
    // Avni answers a visit type it cannot resolve with visits of every type, so each list is checked.
    p.content.filter((e) => !e.Voided && e["Encounter type"] === BREAST_VISITS[KEYS[i]].name),
  );
  const byKey = <T,>(values: T[]) => Object.fromEntries(KEYS.map((k, i) => [k, values[i]])) as Record<VisitKey, T>;
  const forms = byKey(defs);
  const visits = byKey(lists);
  const each = <T,>(of: (k: ClinicianFormKey) => T) =>
    Object.fromEntries(CLINICIAN_FORM_KEYS.map((k) => [k, of(k)])) as Record<ClinicianFormKey, T>;
  const until = nextReferralAt(screening, visits.screening);
  const earlier = earlierBiopsy(screening, visits.screening, visits.imaging, visits.clinician);
  return {
    screening,
    subject,
    forms,
    visits,
    submitted: each((k) => formVisitFor(screening, visits[k], until)),
    booked: each((k) => bookedVisitFor(visits[k], until)),
    nextReferralAt: until,
    earlierBiopsy: earlier && pathInArea(earlier.facilityPath, catchment.nodes) ? earlier : null,
    newerScreening: visits.screening.some(
      (s) => s["Encounter date time"] != null && s["Encounter date time"] > screening["Encounter date time"]!,
    ),
    placesOf: (element) => (places ? placesFor(element.concept, places.nodes, places.types) : []),
    placesFailed: places === null,
  };
}

/**
 * Whether any of the three saved forms differs from what a page holds: saved again, newly there, or gone.
 * Mark case complete checks this on a fresh read, so a colleague's later save (a biopsy marked as
 * advised, say) is never completed over.
 */
export function changedSince(opened: Pick<WomanCase, "submitted">, now: Pick<WomanCase, "submitted">): boolean {
  const version = (v: EncounterApiResponse | null) => (v ? `${v.ID}|${v.audit?.["Last modified at"] ?? ""}` : "");
  return CLINICIAN_FORM_KEYS.some((k) => version(opened.submitted[k]) !== version(now.submitted[k]));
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
    earlierBiopsy: now.earlierBiopsy,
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
