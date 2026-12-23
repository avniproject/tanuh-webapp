import { invalidateEncounterSweeps } from "@/api/encounters";
import { getCatchmentLocations } from "@/api/impl";
import { startQueueRefresh } from "@/components/usePendingQueue";
import { asideMarks } from "./asideStore";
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
    imagingVisits,
    asideMarks(window.localStorage, scope),
  );
  // PE-317: a user sees the women referred to the hospitals in her own area, and no others. If her
  // area cannot be read the load fails, so that nothing outside it is shown by mistake.
  return inFacilities(cases, catchment.nodes);
}

// How often an open list looks for changes. Avni is asked at most once a minute (the reads are kept that long), so a new
// referral shows within a minute and a half; a look in between costs nothing.
const LIST_REFRESH_MS = 30_000;
// Beside another page the list is only a number in the menu, and while a form is filled in every save makes the reads
// stale: each look then reads what changed in all four kinds of visit. So it looks seldom there.
const COUNT_REFRESH_MS = 5 * 60_000;
const CASES_CHANGED = "breast-cases-changed";

/** Something of a case has gone into Avni from here. An open list reads it now: Back opens it before the last save is in. */
export function casesChanged(): void {
  invalidateEncounterSweeps();
  window.dispatchEvent(new Event(CASES_CHANGED));
}

/**
 * Calls `refresh` while the page is visible, on coming back to it (workbook row 13), and after every save made here.
 * Returns how to stop.
 */
export function watchBreastCases(refresh: () => void): () => void {
  const stop = startQueueRefresh(refresh, document, window, LIST_REFRESH_MS);
  const now = () => {
    if (document.visibilityState === "visible") refresh();
  };
  window.addEventListener(CASES_CHANGED, now);
  return () => {
    stop();
    window.removeEventListener(CASES_CHANGED, now);
  };
}

/** The same for the number beside the module's name: with the list on the list's own page, seldom on any other. */
export function watchOpenCount(refresh: () => void, onList: boolean): () => void {
  if (onList) return watchBreastCases(refresh);
  const timer = setInterval(() => {
    if (document.visibilityState === "visible") refresh();
  }, COUNT_REFRESH_MS);
  return () => clearInterval(timer);
}
