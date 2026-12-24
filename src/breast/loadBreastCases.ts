import { getCatchmentLocations } from "@/api/impl";
import { forgetSubjectReads, readSubjects } from "@/api/programList";
import { BREAST_VISITS } from "./breastConcepts";
import { buildBreastCases, inFacilities, type BreastCase } from "./breastList";
import { readBreastVisits } from "./breastStore";
import { draftMarks, type DraftScope } from "./drafts";

// Whether each woman's patient is deleted, as last read (PE-412). The breast list's own, so an oral list's full read,
// which forgets the patient reads the two share, does not send the count beside the module's name back to Avni.
const deleted = new Map<string, boolean>();
// The list's patient read in flight. The count loaded on the same page change waits for it, so the two agree; the
// list's load starts first because React runs the page's effect before the header's.
let listRead: Promise<unknown> = Promise.resolve();

/**
 * The breast worklist of the signed-in user, read visit by visit from Avni and joined here. Each visit type is read
 * from the copy this browser keeps, topped up with what changed since it was saved (breastStore.ts); a save on the
 * case page marks the copy stale, so the list reads the change on its next load. `freshPatients: false` is the load of
 * the count beside the module's name: it checks the women of open cases only.
 */
export async function loadBreastCases(scope: DraftScope, { freshPatients = true } = {}): Promise<BreastCase[]> {
  const [catchment, screenings, riskAssessments, clinicianAssessments, imagingVisits] = await Promise.all([
    getCatchmentLocations(),
    readBreastVisits(BREAST_VISITS.screening.name),
    readBreastVisits(BREAST_VISITS.assessment.name),
    readBreastVisits(BREAST_VISITS.clinician.name),
    readBreastVisits(BREAST_VISITS.imaging.name),
  ]);
  const cases = buildBreastCases(
    screenings,
    riskAssessments,
    clinicianAssessments,
    draftMarks(window.localStorage, scope),
    // An org that does not have the imaging visit type yet must not have other visits read as imaging:
    // Avni answers a visit type it does not know with visits of every type.
    imagingVisits.filter((v) => v["Encounter type"] === BREAST_VISITS.imaging.name),
  );
  // PE-317: a user sees the women referred to the hospitals in her own area, and no others. If her
  // area cannot be read the load fails, so that nothing outside it is shown by mistake.
  const inArea = inFacilities(cases, catchment.nodes);
  // PE-412: a woman deleted on the phone is left out of both tabs and the count. Avni marks only the patient as
  // deleted and leaves her visits as they were, so the list reads each woman afresh on every load; one who cannot be
  // read stays listed. The count beside the module's name, loaded again on every page change, goes by the list's last
  // read and reads only the women of open cases the list has not read yet.
  // shortcut: one patient request per woman ever referred to the user's hospitals, on every list load, and the list
  // waits for them all; move to reading only the patients changed since the last load once a hospital has hundreds.
  if (freshPatients) forgetSubjectReads();
  else await listRead;
  const toRead = freshPatients ? inArea : inArea.filter((c) => !c.completed && !deleted.has(c.subjectUuid));
  const read = readSubjects(toRead.map((c) => c.subjectUuid));
  if (freshPatients) listRead = read;
  for (const [id, patient] of await read) {
    if (patient) deleted.set(id, patient.Voided === true);
    else deleted.delete(id);
  }
  return inArea.filter((c) => deleted.get(c.subjectUuid) !== true);
}
