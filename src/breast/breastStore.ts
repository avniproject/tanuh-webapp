import { getCachedEncounters, keepAnswers, type CachedEncounter, type StoreShape } from "@/api/encounters";
import type { EncounterApiResponse } from "@/api/types";
import { visitTypes } from "@/api/visitTypes";
import { BREAST_OBS, CASE_OBS, FORM_STATUS_OBS, REVIEW_OBS, isDiscarded } from "./breastConcepts";
import { isEmptied } from "./breastList";
import { IMAGING_OBS } from "./imaging";
import { versionOf } from "./version";

/**
 * The answers the breast list reads, and all a stored breast visit keeps. The list names every answer it reads
 * through these five groups, so a new one is kept as soon as it joins a group; BREAST_STORE_SCHEMA then goes up by
 * one, so the visits stored before it are read again.
 */
export const BREAST_LIST_ANSWERS: readonly string[] = [
  ...new Set([
    ...Object.values(BREAST_OBS),
    ...Object.values(FORM_STATUS_OBS),
    ...Object.values(REVIEW_OBS),
    ...Object.values(CASE_OBS),
    ...Object.values(IMAGING_OBS),
  ]),
];

// The format of the breast visits' stored copy. A new number reads every type again from the start, once, in each
// browser. 1: the first, 21 Dec 2026. 2 to 4: builds that reached no site. 5: the final diagnosis and the form's
// version are kept too, and an organisation without the imaging visit type (Tanuh staging, 21 Dec 2026) had stored
// visits of every type under its name.
// Raise it as well when a data fix deletes breast visits outright: a stored copy learns of a voided visit but never of
// a deleted one, which would stay listed (the oral copy's 6, api/encounters.ts).
export const BREAST_STORE_SCHEMA = 5;

export function trimBreastVisit(e: EncounterApiResponse): CachedEncounter {
  const kept = { ...keepAnswers(e, BREAST_LIST_ANSWERS), formVersion: versionOf(e) };
  // A discarded draft that was filled in since may be so by an answer that is dropped here: it loses its mark instead.
  return isDiscarded(e["External ID"]) && !isEmptied(e) ? { ...kept, "External ID": null } : kept;
}

const BREAST_SHAPE: StoreShape = { schema: BREAST_STORE_SCHEMA, trim: trimBreastVisit };

/**
 * Every visit of one breast type, from the copy this browser keeps, topped up with the visits changed since it was
 * saved. Avni takes about a quarter of a second for each visit it answers with (Tanuh UAT, 21 Dec 2026: 46 screenings
 * in 11 s), so reading only the changes is what keeps the list quick. The first load in a browser reads everything.
 * A type the organisation does not have (staging had no imaging visit on 21 Dec 2026) has no visits.
 */
export async function readBreastVisits(encounterType: string): Promise<CachedEncounter[]> {
  return (await visitTypes()).has(encounterType) ? getCachedEncounters(encounterType, BREAST_SHAPE) : [];
}
