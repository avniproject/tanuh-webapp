// The case page's audit log: who saved each part of a case and when, as Avni records it. Avni keeps
// the first save and the last change of a visit, not every change in between, so that is all a row
// can say. The case's completion is the one event recorded in the answers themselves (CASE_OBS).

import { format } from "date-fns";
import type { EncounterApiResponse } from "@/api/types";
import { CASE_OBS, CLINICIAN_FORMS, CLINICIAN_FORM_KEYS, FORM_STATUS_OBS } from "./breastConcepts";
import { savedStatus } from "./breastList";
import { markedComplete } from "./imaging";
import type { WomanCase } from "./womanCase";

export interface AuditEntry {
  /** The step the event belongs to, in the case page's own words. */
  step: string;
  event: string;
  /** Who did it, as Avni names the user; null when not recorded. */
  who: string | null;
  /** When, as an ISO time; null when not recorded. */
  when: string | null;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

function formEntries(step: string, visit: EncounterApiResponse | null, statusConcept: string): AuditEntry[] {
  if (!visit) return [{ step, event: "Not saved yet", who: null, when: null }];
  const status = savedStatus(visit, statusConcept) === "draft" ? "Draft" : "Submitted";
  const audit = visit.audit ?? {};
  const created = { who: text(audit["Created by"]), when: text(audit["Created at"]) };
  const changed = { who: text(audit["Last modified by"]), when: text(audit["Last modified at"]) };
  // Saved once and never changed since: one row says it all.
  if (!changed.when || changed.when === created.when) return [{ step, event: `Saved · ${status}`, ...created }];
  // A visit with a scheduled date was created as a booking (the clinician review is booked when the
  // detailed assessment is first submitted), so its creation is the booking, not a save of the form.
  const booked = !!visit["Earliest scheduled date"];
  return [
    { step, event: booked ? "Booked" : "First saved", ...created },
    { step, event: `Last changed · ${status}`, ...changed },
  ];
}

/** When somebody did something, to follow their name in a sentence; nothing when no time is recorded. */
export const onDate = (iso: string | null | undefined): string => (iso ? ` on ${format(new Date(iso), "d MMM yyyy, HH:mm")}` : "");

/** Who saved a form last, and when, to follow its name in a sentence; nothing when that is not recorded. */
export function lastSaved(visit: EncounterApiResponse | null): string {
  const by = visit?.audit?.["Last modified by"];
  return by ? `, last saved by ${by}${onDate(visit?.audit?.["Last modified at"])}` : "";
}

/** Who last changed a screening and when, or null for one that is as it was first recorded. A correction can change the risk and close questions the hospital has answered. */
export function screeningChange({ audit }: Pick<EncounterApiResponse, "audit">): { who: string | null; when: string } | null {
  const when = text(audit?.["Last modified at"]);
  return when && when !== audit?.["Created at"] ? { who: text(audit?.["Last modified by"]), when } : null;
}

/** The audit rows of a case, in the order of its steps. */
export function auditEntries(woman: Pick<WomanCase, "screening" | "submitted">, screeningStep: string): AuditEntry[] {
  const rows: AuditEntry[] = [
    {
      step: screeningStep,
      event: "Recorded on the phone",
      who: text(woman.screening.audit?.["Created by"]),
      when: text(woman.screening["Encounter date time"]),
    },
  ];
  const corrected = screeningChange(woman.screening);
  if (corrected) rows.push({ step: screeningStep, event: "Last changed", ...corrected });
  for (const k of CLINICIAN_FORM_KEYS) rows.push(...formEntries(CLINICIAN_FORMS[k].title, woman.submitted[k], FORM_STATUS_OBS[k]));
  const clinicianObs = woman.submitted.clinician?.observations ?? {};
  // Who marked it complete stays recorded when an update opens the case again (submit.ts).
  const completedOn = text(clinicianObs[CASE_OBS.completedOn]);
  if (completedOn || markedComplete(clinicianObs)) {
    rows.push({
      step: "Case",
      event: markedComplete(clinicianObs) ? "Marked complete" : "Marked complete, opened again since",
      who: text(clinicianObs[CASE_OBS.completedBy]),
      when: completedOn,
    });
  }
  return rows;
}
