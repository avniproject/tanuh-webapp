import { getConcept } from "./concepts";
import { STORE_REQUEST_TIMEOUT_MS, isCompleted, isScheduled, sweepProgramEncounters, withTimeout } from "./encounters";
import { addressChain, inSubtree, patientsInLocation } from "./address";
import { type EncounterListParams, type EncounterWithLocation } from "./impl";
import { createLimiter } from "./limiter";
import { getSubject } from "./subjects";
import type { SubjectApiResponse } from "./types";

// ---------------------------------------------------------------------------
// The list tabs' rows for encounters recorded INSIDE a program (Tanuh Staging
// records the oral-cancer chain in the NCD program, PE-83).
//
// The tabs normally come from /api/impl/encountersWithLocation, which reads
// only the standalone encounter table. For program encounters the same
// EncounterWithLocation rows are built here from the stock program API: the
// encounters of the type, each subject fetched for its Case ID and address at most once in
// five minutes, and the location / referral-facility filters applied by address
// chain in the browser (the impl endpoint does those in SQL).
//
// Scale: one subject request per patient with a program review, every five minutes. Fine for the
// staging org; an org with many program visits needs encountersWithLocation to
// return them server-side instead (CPG-2170 territory).
// ---------------------------------------------------------------------------

// A patient's read serves for five minutes, not for the page's life: a patient deleted on the phone changes nothing else
// the lists read, so the deletion would never show (PE-412). Nor for one full read only: each tile, tab and filter is a
// full read, so every click asked for every patient again (PE-414). A read still in flight is shared by an overlapping
// full read, so the lists never ask for a patient twice at once. Subject uuids are unique across orgs, so a sign-in
// change cannot serve another org's row from here. At most ten are in flight at once, from every caller together
// (tanuh-webapp#4 review).
export const PATIENT_READ_MAX_AGE_MS = 5 * 60_000;
const subjectMemo = new Map<string, { at: number; read: Promise<SubjectApiResponse> }>();
const subjectsInFlight = new Set<string>();
const subjectReads = createLimiter(10);

// Every full read of the lists calls this first: patients asked for five minutes ago or more are read afresh by it
// (PE-412). A read in flight is kept, however old.
export function forgetSubjectReads(): void {
  const old = Date.now() - PATIENT_READ_MAX_AGE_MS;
  for (const [uuid, { at }] of subjectMemo) if (at <= old && !subjectsInFlight.has(uuid)) subjectMemo.delete(uuid);
}

export function subjectOnce(uuid: string): Promise<SubjectApiResponse> {
  const known = subjectMemo.get(uuid);
  if (known) return known.read;
  // A read the server never answers would otherwise stay in flight, shared by every later full read, for good.
  const read = subjectReads(() => withTimeout(getSubject(uuid), STORE_REQUEST_TIMEOUT_MS));
  subjectMemo.set(uuid, { at: Date.now(), read });
  subjectsInFlight.add(uuid);
  // A failed read is dropped at once, so the next caller asks again.
  read.then(
    () => subjectsInFlight.delete(uuid),
    () => {
      subjectsInFlight.delete(uuid);
      subjectMemo.delete(uuid);
    },
  );
  return read;
}

// Each patient once, ten at a time; a failed read is null so its row stays, without the patient's details
// (tanuh-webapp#4).
export async function readSubjects(ids: Iterable<string>): Promise<Map<string, SubjectApiResponse | null>> {
  const unique = [...new Set(ids)];
  const settled = await Promise.allSettled(unique.map((id) => subjectOnce(id)));
  return new Map(unique.map((id, i) => {
    const result = settled[i];
    return [id, result.status === "fulfilled" ? result.value : null];
  }));
}

// `unchecked` holds the rows kept under the location filter because their patient could not be read, so they could
// not be placed (tanuh-webapp#4 review); the list says how many.
export async function getProgramEncountersWithLocation(
  p: Omit<EncounterListParams, "page" | "size">,
): Promise<{ rows: EncounterWithLocation[]; unchecked: Set<string> }> {
  const encounters = (await sweepProgramEncounters(p.encounterType)).filter((e) =>
    p.status === "scheduled" ? isScheduled(e) : p.status === "completed" ? isCompleted(e) : !e.Voided,
  );
  if (encounters.length === 0) return { rows: [], unchecked: new Set() };

  let subjectIds = [...new Set(encounters.map((e) => e["Subject ID"]))];
  const subjects = await readSubjects(subjectIds);
  // The reviews of a deleted patient are left out, booked and completed alike (PE-412).
  subjectIds = subjectIds.filter((id) => subjects.get(id)?.Voided !== true);

  let unplaced = new Set<string>();
  if (p.locationUuid) {
    const placed = patientsInLocation(subjectIds, subjects, await addressChain(p.locationUuid));
    subjectIds = subjectIds.filter((id) => placed.kept.has(id));
    unplaced = placed.unplaced;
  }
  if (p.linkedEncounterType && p.linkedObservationConceptUuid && p.linkedLocationUuid) {
    const [chain, concept, linked] = await Promise.all([
      addressChain(p.linkedLocationUuid),
      getConcept(p.linkedObservationConceptUuid),
      sweepProgramEncounters(p.linkedEncounterType),
    ]);
    const matching = new Set(
      linked
        .filter((e) => isCompleted(e) && inSubtree(e.observations?.[concept.name], chain))
        .map((e) => e["Subject ID"]),
    );
    subjectIds = subjectIds.filter((id) => matching.has(id));
  }

  const keep = new Set(subjectIds);
  const rows = encounters
    .filter((e) => keep.has(e["Subject ID"]))
    .map((e) => {
      const subject = subjects.get(e["Subject ID"]);
      const location: Record<string, string> = {};
      for (const [type, name] of Object.entries(subject?.location ?? {})) if (name) location[type] = name;
      return {
        encounterUuid: e.ID,
        encounterTypeName: e["Encounter type"],
        encounterDateTime: e["Encounter date time"],
        earliestScheduledDate: e["Earliest scheduled date"],
        voided: e.Voided,
        subject: {
          uuid: e["Subject ID"],
          externalId: subject?.["External ID"] ?? e["Subject external ID"],
          // The review UI is name-blind; the impl endpoint's displayName is not shown either.
          displayName: "",
          location,
          voided: subject?.Voided === true,
        },
        lastModifiedBy: isCompleted(e) ? (e.audit?.["Last modified by"] ?? null) : null,
      };
    });
  return { rows, unchecked: new Set(rows.filter((r) => unplaced.has(r.subject.uuid)).map((r) => r.encounterUuid)) };
}
