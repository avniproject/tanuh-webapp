import { describe, expect, it } from "vitest";
import { conclusionText, readReviewConclusion, withConclusion, withHighRisk } from "./tanuhConcepts";

// PE-391: the Completed tab's Clinician's conclusion, read from a completed review.
describe("readReviewConclusion", () => {
  it("reads the provisional diagnosis", () =>
    expect(readReviewConclusion({ "Provisional diagnosis": "Oral cavity normal" })).toEqual({
      diagnosis: "Oral cavity normal",
      label: "Oral cavity normal",
    }));
  it("adds the sub-type when there is one", () =>
    expect(
      readReviewConclusion({
        "Provisional diagnosis": "Non-homogeneous leukoplakia",
        "Provisional diagnosis sub-type": "Speckled oral leukoplakia",
      }),
    ).toEqual({ diagnosis: "Non-homogeneous leukoplakia", label: "Non-homogeneous leukoplakia – Speckled oral leukoplakia" }));
  it("reads a one-element array as its answer", () =>
    expect(readReviewConclusion({ "Provisional diagnosis": ["Erythroplakia"] }).label).toBe("Erythroplakia"));
  it("reads a limited-mouth review's N/A as recorded", () =>
    expect(readReviewConclusion({ "Provisional diagnosis": "N/A" }).label).toBe("N/A"));
  it("has none for a review from before the 2.0 form, or with nothing recorded", () => {
    expect(readReviewConclusion({ "OPMD diagnoses": ["Leukoplakia"] })).toEqual({});
    expect(readReviewConclusion({})).toEqual({});
    expect(readReviewConclusion({ "Provisional diagnosis": "" })).toEqual({});
  });
  it("ignores a sub-type without a diagnosis", () =>
    expect(readReviewConclusion({ "Provisional diagnosis sub-type": "Erythroplakia" })).toEqual({}));
});

describe("conclusionText, the Clinician's conclusion cell", () => {
  it("shows … until the review is read", () => expect(conclusionText(undefined)).toBe("…"));
  it("shows — for a review recorded with no diagnosis", () => expect(conclusionText({})).toBe("—"));
  it("shows the diagnosis and sub-type", () =>
    expect(conclusionText({ diagnosis: "Erythroplakia", label: "Erythroplakia" })).toBe("Erythroplakia"));
});

describe("withConclusion, the Completed tab's conclusion filter", () => {
  const rows = [{ encounterUuid: "r1" }, { encounterUuid: "r2" }, { encounterUuid: "r3" }];
  const read = new Map([
    ["r1", { diagnosis: "Erythroplakia", label: "Erythroplakia" }],
    ["r2", {}],
  ]);

  it("passes every row through when no conclusion is chosen, read or not", () => {
    expect(withConclusion(rows, null, null)).toBe(rows);
    expect(withConclusion(rows, read, null)).toBe(rows);
  });
  it("gives nothing to show until the conclusions are read, so an unfiltered list never passes for a filtered one", () =>
    expect(withConclusion(rows, null, "Erythroplakia")).toBeNull());
  it("keeps only the rows with the chosen diagnosis", () =>
    expect(withConclusion(rows, read, "Erythroplakia")).toEqual([{ encounterUuid: "r1" }]));
});

describe("withHighRisk, the Completed tab's High Risk filter", () => {
  const rows = [{ encounterUuid: "a" }, { encounterUuid: "b" }];

  it("passes every row through while the filter is off, whether or not the risk read has come back", () => {
    expect(withHighRisk(rows, null, false)).toBe(rows);
    expect(withHighRisk(rows, new Set(["a"]), false)).toBe(rows);
  });

  it("gives nothing while the filter is on and the risk read has not come back, so the whole list never shows as High Risk", () => {
    expect(withHighRisk(rows, null, true)).toBeNull();
    expect(withHighRisk(rows, undefined, true)).toBeNull();
  });

  it("keeps only the High Risk reviews once the read has come back", () => {
    expect(withHighRisk(rows, new Set(["b"]), true)).toEqual([{ encounterUuid: "b" }]);
  });
});
