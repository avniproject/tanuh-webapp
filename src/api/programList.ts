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
// encounters of the type, each subject fetched once per full read for its Case ID and
// address, and the location / referral-facility filters applied by address
// chain in the browser (the impl endpoint does those in SQL).
//
// Scale: one subject request per patient with a program review, per full read. Fine for the
// staging org; an org with many program visits needs encountersWithLocation to
// return them server-side instead (CPG-2170 territory).
// ---------------------------------------------------------------------------

// One request per patient per full read, not per page: a patient deleted on the phone changes nothing else the lists
// read, so a memo kept for the page's life would never show the deletion (PE-412). A read still in flight survives
// the forget and is shared by an overlapping full read, so the lists never ask for a patient twice at once. Subject uuids
// are unique across orgs, so a sign-in change cannot serve another org's row from here. At most ten are in flight at
// once, from every caller together (tanuh-webapp#4 review).
const subjectMemo = new Map<string, Promise<SubjectApiResponse>>();
const subjectsInFlight = new Set<string>();
const subjectReads = createLimiter(10);

// Every full read of the lists calls this first, so the next read sees patients afresh (PE-412). Reads that have
// settled are dropped; a read in flight is kept.
export function forgetSubjectReads(): void {
  for (const uuid of subjectMemo.keys()) if (!subjectsInFlight.has(uuid)) subjectMemo.delete(uuid);
}

export function subjectOnce(uuid: string): Promise<SubjectApiResponse> {
  let cached = subjectMemo.get(uuid);
  if (!cached) {
    // A read the server never answers would otherwise stay in flight, shared by every later full read, for good.
    cached = subjectReads(() => withTimeout(getSubject(uuid), STORE_REQUEST_TIMEOUT_MS));
    subjectMemo.set(uuid, cached);
    subjectsInFlight.add(uuid);
    // A failed read is dropped at once, so the next caller asks again.
    cached.then(
      () => subjectsInFlight.delete(uuid),
      () => {
        subjectsInFlight.delete(uuid);
        subjectMemo.delete(uuid);
      },
    );
  }
  return cached;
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
  // A booked review of a deleted patient is left out, as avni-server does; completed ones stay, marked (PE-412).
  if (p.status === "scheduled") subjectIds = subjectIds.filter((id) => subjects.get(id)?.Voided !== true);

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
