// What becomes of the copies this browser keeps of a case's forms (drafts.ts) when the case is opened.
import { loadAside, setAside, type Asides } from "./asideStore";
import { CLINICIAN_FORM_KEYS, type ClinicianFormKey } from "./breastConcepts";
import { deleteDraft, loadDraft, restorableDraft, settleSent, type DraftScope } from "./drafts";
import type { Sent } from "./lostReply";
import { allInAvni, viewOf, type WomanCase } from "./womanCase";

/**
 * Called with the case as it was just read. A copy whose last save had gone in without an answer goes on from that save.
 * One that holds nothing Avni does not have goes. One begun on a version saved over since no longer fits the form
 * (restorableDraft): its changes are set aside. Returns what was sent from the copies that stay and is still without an
 * answer, and all that is set aside.
 */
export function takeUpCopies(
  storage: Storage,
  scope: DraftScope,
  woman: WomanCase,
): { unsure: Partial<Record<ClinicianFormKey, Sent>>; asides: Asides } {
  const unsure: Partial<Record<ClinicianFormKey, Sent>> = {};
  const asides: Asides = {};
  for (const form of CLINICIAN_FORM_KEYS) {
    const at = [storage, scope, woman.screening.ID, form] as const;
    const saved = woman.submitted[form];
    settleSent(...at, saved);
    const copy = loadDraft(...at);
    let aside = loadAside(...at);
    if (copy && !restorableDraft(copy, saved)) {
      deleteDraft(...at); // before its changes are kept anew, which a full storage would refuse
      aside = setAside(...at, copy, saved);
    } else if (copy?.sent) unsure[form] = copy.sent;
    else if (copy && allInAvni(woman, form, viewOf(woman, form, copy.answers))) deleteDraft(...at);
    if (aside) asides[form] = aside;
  }
  return { unsure, asides };
}
