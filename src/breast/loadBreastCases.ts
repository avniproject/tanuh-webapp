import { getCatchmentLocations } from "@/api/impl";
import { startQueueRefresh } from "@/components/usePendingQueue";
import { BREAST_VISITS } from "./breastConcepts";
import { buildBreastCases, inFacilities, type BreastCase } from "./breastList";
import { readBreastVisits } from "./breastStore";
import { keptDrafts, type DraftScope } from "./drafts";

/**
 * The breast worklist of the signed-in user, read visit by visit from Avni and joined here. Each visit type is read
 * from the copy this browser keeps, topped up with what changed since it was saved (breastStore.ts); a save on the
 * case page marks the copy stale, so the list reads the change on its next load.
 */
export async function loadBreastCases(scope: DraftScope): Promise<BreastCase[]> {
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
    keptDrafts(window.localStorage, scope),
    // An org that does not have the imaging visit type yet must not have other visits read as imaging:
    // Avni answers a visit type it does not know with visits of every type.
    imagingVisits.filter((v) => v["Encounter type"] === BREAST_VISITS.imaging.name),
  );
  // PE-317: a user sees the women referred to the hospitals in her own area, and no others. If her
  // area cannot be read the load fails, so that nothing outside it is shown by mistake.
  return inFacilities(cases, catchment.nodes);
}

// How often an open list looks for changes. Avni is asked at most once a minute (the reads are kept that long), so a new
// referral shows within a minute and a half; a look in between costs nothing.
const LIST_REFRESH_MS = 30_000;

/** Calls `refresh` while the page is visible, and on coming back to it (workbook row 13). Returns how to stop. */
export const watchBreastCases = (refresh: () => void): (() => void) => startQueueRefresh(refresh, document, window, LIST_REFRESH_MS);
