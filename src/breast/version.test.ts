import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { trimBreastVisit } from "./breastStore";
import { versionOf } from "./version";

const T1 = "2026-12-20T10:00:00.000Z";
const T2 = "2026-12-22T08:00:00.000Z";
const visit = (type: string, observations: Record<string, unknown>, lastModified = T1, on = "2026-12-20T09:00:00.000Z") =>
  ({ ID: "v", "Encounter type": type, "Encounter date time": on, observations, audit: { "Last modified at": lastModified } }) as unknown as EncounterApiResponse;
const review = (observations: Record<string, unknown>, lastModified = T1, on?: string) => visit("Breast Clinician Assessment", observations, lastModified, on);
const answers = { "PS Final diagnosis": "Benign", "PS Clinician case notes": "Seen today.", "PS Clinician form status": "Submitted" };

describe("versionOf: which saved version of a form a page or a browser copy was begun from", () => {
  it("is when the form was last saved, for the Detailed assessment and Imaging & reports", () => {
    expect(versionOf(visit("Breast Cancer Risk Assessment", {}, T1))).toBe(T1);
    expect(versionOf(visit("Breast Imaging and Reports", { "PS Biopsy status": "Not advised" }, T2))).toBe(T2);
  });

  it("is nothing where no form is saved", () => {
    expect(versionOf(null)).toBeNull();
    expect(versionOf(undefined)).toBeNull();
  });

  // 22 Dec 2026: completing a case and opening it again write on the review, and each made a review being typed count as out of date.
  it("of a review, stays the same when only the case's status is written on it", () => {
    const before = versionOf(review(answers));
    const completed = { ...answers, "PS Case status": "Completed", "PS Case completed by": "Dr B", "PS Case completed on": T2 };
    expect(versionOf(review(completed, T2))).toBe(before);
    expect(versionOf(review({ ...completed, "PS Case status": "Open" }, "2026-12-22T09:00:00.000Z"))).toBe(before);
  });

  it("of a review, changes with every answer somebody gives on it, and with its date", () => {
    const versions = [
      review(answers),
      review({ ...answers, "PS Final diagnosis": "Probably benign" }),
      review({ ...answers, "PS Clinician case notes": "Seen today" }),
      review({ ...answers, "PS Clinician form status": "Draft" }),
      review({ ...answers, "PS Clinician risk classification": "High Risk" }),
      review(answers, T1, "2026-12-21T09:00:00.000Z"),
    ].map(versionOf);
    expect(new Set(versions).size).toBe(6);
  });

  it("of a review, does not count the order of the answers, or one that was emptied", () => {
    const reordered = { "PS Clinician form status": "Submitted", "PS Clinician case notes": "Seen today.", "PS Clinician risk classification": null, "PS Final diagnosis": "Benign" };
    expect(versionOf(review(reordered, T2))).toBe(versionOf(review(answers)));
  });

  it("of a review, carries none of its words", () => {
    expect(versionOf(review(answers))).toMatch(/^\d{32}$/);
  });

  it("is the same for the list's stored copy, which drops the notes it is worked out from", () => {
    for (const v of [review(answers), visit("Breast Imaging and Reports", {}), visit("Breast Cancer Risk Assessment", {})]) {
      expect(versionOf(trimBreastVisit(v))).toBe(versionOf(v));
    }
  });
});
