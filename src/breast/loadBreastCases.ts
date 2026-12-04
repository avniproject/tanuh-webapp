import { sweepEncounters } from "@/api/encounters";
import { getCatchmentLocations } from "@/api/impl";
import { BREAST_VISITS } from "./breastConcepts";
import { buildBreastCases, inFacilities, type BreastCase } from "./breastList";
import { draftMarks, type DraftScope } from "./drafts";

/**
 * The breast worklist of the signed-in user, read visit by visit from Avni and joined here. The four reads are the
 * portal's cached org-wide sweeps, so they stop at 3,000 visits of a type (encounters.ts).
 */
export async function loadBreastCases(scope: DraftScope): Promise<BreastCase[]> {
  const [catchment, screenings, riskAssessments, clinicianAssessments, imagingVisits] = await Promise.all([
    getCatchmentLocations(),
    sweepEncounters(BREAST_VISITS.screening.name),
    sweepEncounters(BREAST_VISITS.assessment.name),
    sweepEncounters(BREAST_VISITS.clinician.name),
    sweepEncounters(BREAST_VISITS.imaging.name),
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
  return inFacilities(cases, new Set(catchment.nodes.map((n) => n.name)));
}
