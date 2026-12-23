import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { buildBreastCases, formVisitFor } from "./breastList";
import { BREAST_STORE_SCHEMA, trimBreastVisit } from "./breastStore";
import { draftMark } from "./drafts";
import { versionOf } from "./version";

const day = (d: number) => new Date(Date.UTC(2026, 11, d, 10)).toISOString();
const visit = (ID: string, type: string, subject: string, on: number, observations: Record<string, unknown>): EncounterApiResponse =>
  ({
    ID,
    "Subject ID": subject,
    "Subject external ID": null,
    "Subject type": "Patient",
    Voided: false,
    "External ID": null,
    "Encounter type": type,
    "Encounter date time": day(on),
    "Earliest scheduled date": null,
    "Max scheduled date": null,
    "Cancel date time": null,
    observations,
    audit: { "Created at": day(on), "Created by": "worker", "Last modified at": day(on), "Last modified by": "doctor" },
  }) as EncounterApiResponse;

// Every answer the list reads, beside answers it does not: a photo, a typed note and the patient-facing summary.
const screenings = [
  visit("s1", "Breast Cancer Screening", "w1", 1, {
    "PS Refer for breast care": ["Yes"],
    "PS Any breast symptoms": "No",
    "PS Risk Class": ["HIGH RISK"],
    "PS Age years": 41,
    "Encounter ID": "P4001BCS001",
    "PS Breast referral facility": { "District Hospital": "DH One", District: "Bengaluru Rural" },
    "PS Breast photo": "https://s3/photo.jpg",
    "PS Breast risk result summary": "Your result is ...",
  }),
  visit("s2", "Breast Cancer Screening", "w2", 2, {
    "PS Refer for breast care": "Yes",
    "PS Any breast symptoms": "Yes",
    "PS Age years": 52,
    "Encounter ID": "P4002BCS001",
    "PS Breast referral other facility": "A clinic typed in",
    "PS Notes": "typed by the worker",
  }),
];
const assessments = [visit("a1", "Breast Cancer Risk Assessment", "w1", 3, { "PS Assessment form status": "Submitted", "PS Lump size": 2 })];
const imaging = [
  visit("i1", "Breast Imaging and Reports", "w1", 4, {
    "PS Imaging performed": "Mammogram",
    "PS Mammogram BI-RADS": "BI-RADS 4",
    "PS Breast density": "C - heterogeneously dense",
    "PS Biopsy status": "Not advised",
    "PS Imaging form status": "Submitted",
    "PS Mammogram report": "https://s3/report.pdf",
  }),
];
const clinician = [
  visit("c1", "Breast Clinician Assessment", "w1", 5, {
    "PS Clinician form status": "Submitted",
    "PS Case status": "Open",
    "PS Final diagnosis": "Suspicious – biopsy advised",
    "PS Clinician case notes": "typed by the doctor",
  }),
];

describe("the breast visits this browser keeps", () => {
  it("make the same list as the visits Avni answers with", () => {
    const copy = (basedOn: string | null) => ({ answers: { a: 1 }, savedAt: day(6), basedOn });
    const drafts = new Map([
      [draftMark("s2", "assessment"), copy(null)],
      [draftMark("s1", "imaging"), copy(day(4))], // changes to a submitted form, not sent
      [draftMark("s1", "clinician"), copy(versionOf(clinician[0]))],
    ]);
    const trim = (rows: EncounterApiResponse[]) => rows.map(trimBreastVisit);
    const fromCopy = buildBreastCases(trim(screenings), trim(assessments), trim(clinician), drafts, trim(imaging));
    expect(fromCopy).toEqual(buildBreastCases(screenings, assessments, clinician, drafts, imaging));
    expect(fromCopy.find((c) => c.screeningUuid === "s1")?.unsent).toEqual(["imaging", "clinician"]);
  });

  it("keep only the answers the list reads, with the visit's dates and who created it", () => {
    const kept = trimBreastVisit(screenings[0]);
    expect(Object.keys(kept.observations ?? {}).sort()).toEqual(
      ["Encounter ID", "PS Age years", "PS Any breast symptoms", "PS Breast referral facility", "PS Refer for breast care", "PS Risk Class"],
    );
    expect(kept["Encounter date time"]).toBe(day(1));
    expect(kept.audit).toEqual({ "Created at": day(1), "Created by": "worker", "Last modified at": day(1) });
    expect(Object.keys(trimBreastVisit(imaging[0]).observations ?? {})).not.toContain("PS Mammogram report");
  });

  // An answer the list does not read, a height say, makes a discarded draft her form again as well (breastList.ts, isEmptied).
  it("tell a discarded draft that was filled in since from one that is as discarding left it", () => {
    const left = { "Encounter ID": "P1BRA001", "PS Assessment form status": "Draft" };
    const kept = (observations: Record<string, unknown>) => trimBreastVisit({ ...assessments[0], "External ID": "discarded-a1", observations });
    const shown = (observations: Record<string, unknown>) => formVisitFor(screenings.find((s) => s["Subject ID"] === assessments[0]["Subject ID"])!, [kept(observations)], screenings);
    expect(shown(left)).toBeNull();
    expect(shown({ ...left, "PS Height cm": 158 })).toMatchObject({ ID: assessments[0].ID });
  });

  // Without it a biopsy that only the final diagnosis advises would not count on the list, though the case page shows it.
  it("keep the final diagnosis, and are read again in a browser that stored them without it", () => {
    const kept = trimBreastVisit(clinician[0]).observations ?? {};
    expect(kept["PS Final diagnosis"]).toBe("Suspicious – biopsy advised");
    expect(kept).not.toHaveProperty("PS Clinician case notes");
    // 1 is the copy in browsers since 21 Dec 2026; 2 to 4 were builds that reached no site.
    expect(BREAST_STORE_SCHEMA).toBe(5);
  });
});
