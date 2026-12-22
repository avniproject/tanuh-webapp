import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { changedSince, withSaved, type WomanCase } from "./womanCase";

// Mark case complete reads the case again first: it must not complete a case a colleague has changed
// since this page was opened (a biopsy marked as advised keeps the case open).
const visit = (id: string, modified: string) => ({ ID: id, audit: { "Last modified at": modified } }) as unknown as EncounterApiResponse;
const forms = (over: Partial<Record<"assessment" | "imaging" | "clinician", EncounterApiResponse | null>> = {}) => ({
  submitted: { assessment: visit("a", "t1"), imaging: visit("i", "t1"), clinician: visit("c", "t1"), ...over },
});

describe("changedSince", () => {
  it("is false when every saved form is as it was when the page opened", () => {
    expect(changedSince(forms(), forms())).toBe(false);
  });

  it("is true when a colleague saved any of the three forms, or a form appeared or went", () => {
    expect(changedSince(forms(), forms({ imaging: visit("i", "t2") }))).toBe(true);
    expect(changedSince(forms(), forms({ clinician: visit("c2", "t1") }))).toBe(true);
    expect(changedSince(forms({ imaging: null }), forms())).toBe(true);
    expect(changedSince(forms(), forms({ assessment: null }))).toBe(true);
  });
});

describe("withSaved", () => {
  const woman = {
    visits: { screening: [], assessment: [], imaging: [visit("i", "t1")], clinician: [visit("b", "t1")] },
    submitted: { assessment: null, imaging: visit("i", "t1"), clinician: null },
    booked: { assessment: null, imaging: null, clinician: visit("b", "t1") },
  } as unknown as WomanCase;

  it("puts the visit as Avni now holds it in place of the one the page had", () => {
    const now = withSaved(woman, "imaging", visit("i", "t2"));
    expect(now.submitted.imaging).toEqual(visit("i", "t2"));
    expect(now.visits.imaging).toEqual([visit("i", "t2")]);
    expect(now.booked).toEqual(woman.booked);
  });

  it("no longer counts a booked visit as booked once a form is saved on it", () => {
    const now = withSaved(woman, "clinician", visit("b", "t2"));
    expect(now.submitted.clinician).toEqual(visit("b", "t2"));
    expect(now.booked.clinician).toBeNull();
    expect(now.visits.clinician).toHaveLength(1);
  });
});
