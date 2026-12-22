// What becomes of the copies this browser keeps of a case's forms (drafts.ts) when the case is opened.
import { CLINICIAN_FORM_KEYS, type ClinicianFormKey } from "./breastConcepts";
import { deleteDraft, loadDraft, restorableDraft, settleSent, type DraftScope } from "./drafts";
import type { Sent } from "./lostReply";
import { allInAvni, viewOf, type WomanCase } from "./womanCase";

/**
 * Called with the case as it was just read. A copy whose last save had gone in without an answer goes on from that save.
 * One that holds nothing Avni does not have goes, and so does one begun on a version saved over since: it is never shown
 * again (restorableDraft), and signing out would warn of changes that cannot be opened. Returns what was sent from the
 * others and is still without an answer.
 */
export function takeUpCopies(storage: Storage, scope: DraftScope, woman: WomanCase): Partial<Record<ClinicianFormKey, Sent>> {
  const unsure: Partial<Record<ClinicianFormKey, Sent>> = {};
  for (const form of CLINICIAN_FORM_KEYS) {
    const at = [storage, scope, woman.screening.ID, form] as const;
    const saved = woman.submitted[form];
    settleSent(...at, saved);
    const copy = loadDraft(...at);
    if (!copy) continue;
    if (!restorableDraft(copy, saved) || (!copy.sent && allInAvni(woman, form, viewOf(woman, form, copy.answers)))) deleteDraft(...at);
    else if (copy.sent) unsure[form] = copy.sent;
  }
  return unsure;
}
