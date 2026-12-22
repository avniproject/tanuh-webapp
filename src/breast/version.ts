import type { CachedEncounter } from "@/api/encounters";
import type { EncounterApiResponse } from "@/api/types";
import { BREAST_VISITS, CASE_OBS } from "./breastConcepts";
import { digitsFrom } from "./digits";

const CASE_ANSWERS: readonly string[] = Object.values(CASE_OBS);

/** The answers given on a form. The case's status is left out: the app itself writes it, on the clinician review. */
export const formAnswers = (observations: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(observations ?? {}).filter(([name, value]) => value != null && !CASE_ANSWERS.includes(name)));

/**
 * Which saved version of a form a page or a browser copy was begun from: null when none is saved, else when the form
 * was last saved. A clinician review goes by the answers given on it instead. The app itself writes the case's status
 * there, when a case is completed or opened again, and that must not make a review being typed count as out of date.
 * The answers are reduced to a number, which the list's stored copy keeps in place of the notes it drops.
 */
export function versionOf(visit: CachedEncounter | null | undefined): string | null {
  if (!visit) return null;
  if (visit.formVersion !== undefined) return visit.formVersion;
  if (visit["Encounter type"] !== BREAST_VISITS.clinician.name) return visit.audit?.["Last modified at"] ?? null;
  const answers = Object.entries(formAnswers(visit.observations)).sort(([a], [b]) => (a < b ? -1 : 1));
  return digitsFrom(JSON.stringify([visit["Encounter date time"], answers]), 32);
}

export const sameVersion = (a: EncounterApiResponse | null, b: EncounterApiResponse | null): boolean => a?.ID === b?.ID && versionOf(a) === versionOf(b);
