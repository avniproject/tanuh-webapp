import { invalidateEncounterSweeps } from "@/api/encounters";
import { getCatchmentLocations } from "@/api/impl";
import { forgetSubjectReads, readSubjects } from "@/api/programList";
import { startQueueRefresh } from "@/components/usePendingQueue";
import { asideMarks } from "./asideStore";
import { BREAST_VISITS } from "./breastConcepts";
import { buildBreastCases, inFacilities, type BreastCase } from "./breastList";
import { readBreastVisits } from "./breastStore";
import { keptDrafts, type DraftScope } from "./drafts";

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
    keptDrafts(window.localStorage, scope),
    imagingVisits,
    asideMarks(window.localStorage, scope),
  );
  // PE-317: a user sees the women referred to the hospitals in her own area, and no others. If her
  // area cannot be read the load fails, so that nothing outside it is shown by mistake.
  const inArea = inFacilities(cases, catchment.nodes);
  // PE-412: a woman deleted on the phone is left out of both tabs and the count. Avni marks only the patient as
  // deleted and leaves her visits as they were, so the list reads the women themselves: each at most once in five
  // minutes (programList.ts), as an open list loads itself twice a minute. One who cannot be read stays listed. The
  // count beside the module's name, loaded again on every page change, goes by the list's last read and reads only the
  // women of open cases the list has not read yet.
  // shortcut: one patient request per woman ever referred to the user's hospitals, every five minutes, and the list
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
