import { describe, expect, it } from "vitest";
import { biopsyPending, caseProgress, groundTruth, imagingRecorded, nextPending, pendingItems } from "./imaging";

const mammogram = (extra: Record<string, unknown> = {}) => ({
  "PS Imaging performed": "Mammogram",
  "PS Mammogram BI-RADS": "BI-RADS 1",
  "PS Breast density": "B · scattered fibroglandular",
  ...extra,
});
const submitted = { assessment: "submitted", imaging: "submitted", clinician: "submitted" } as const;

describe("imagingRecorded", () => {
  it("is false until someone says what imaging was done", () => {
    expect(imagingRecorded({})).toBe(false);
  });

  it("is true when imaging was not performed", () => {
    expect(imagingRecorded({ "PS Imaging performed": "Not performed" })).toBe(true);
  });

  it("needs both BI-RADS and density for a mammogram", () => {
    expect(imagingRecorded(mammogram())).toBe(true);
    expect(imagingRecorded(mammogram({ "PS Breast density": undefined }))).toBe(false);
    expect(imagingRecorded(mammogram({ "PS Mammogram BI-RADS": "" }))).toBe(false);
  });

  it("needs every performed test when both were done", () => {
    const both = mammogram({ "PS Imaging performed": "Mammogram and Ultrasound" });
    expect(imagingRecorded(both)).toBe(false);
    expect(imagingRecorded({ ...both, "PS Ultrasound BI-RADS": "BI-RADS 2" })).toBe(true);
  });

  it("reads 'both' whichever way Avni capitalises it", () => {
    const both = mammogram({ "PS Imaging performed": "Mammogram and ultrasound" });
    expect(imagingRecorded(both)).toBe(false);
    expect(imagingRecorded({ ...both, "PS Ultrasound BI-RADS": "BI-RADS 1" })).toBe(true);
  });

  it("needs only the ultrasound BI-RADS for an ultrasound", () => {
    expect(imagingRecorded({ "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 0" })).toBe(true);
  });

  it("does not wait for a biopsy", () => {
    expect(imagingRecorded(mammogram({ "PS Biopsy status": "Done – result awaited" }))).toBe(true);
  });
});

describe("biopsyPending", () => {
  it("is pending while advised or awaited", () => {
    expect(biopsyPending({ "PS Biopsy status": "Advised – not yet done" })).toBe(true);
    expect(biopsyPending({ "PS Biopsy status": "Done – result awaited" })).toBe(true);
  });

  it("is pending when the result is said to be available but is not recorded", () => {
    expect(biopsyPending({ "PS Biopsy status": "Result available" })).toBe(true);
    expect(biopsyPending({ "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" })).toBe(false);
  });

  it("is not pending when not advised or not answered", () => {
    expect(biopsyPending({ "PS Biopsy status": "Not advised" })).toBe(false);
    expect(biopsyPending({})).toBe(false);
  });
});

describe("groundTruth", () => {
  it("is not calculated before imaging", () => {
    expect(groundTruth({})).toBeNull();
  });

  it("is not calculated while a performed test still lacks its results", () => {
    expect(groundTruth({ "PS Imaging performed": "Mammogram" })).toBeNull();
    expect(groundTruth({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 4" })).toBeNull();
    expect(groundTruth(mammogram({ "PS Imaging performed": "Mammogram and Ultrasound", "PS Mammogram BI-RADS": "BI-RADS 5" }))).toBeNull();
  });

  it("is High for BI-RADS 3, 4 or 5 on either test", () => {
    for (const n of [3, 4, 5]) {
      expect(groundTruth(mammogram({ "PS Mammogram BI-RADS": `BI-RADS ${n}` }))).toBe("High");
    }
    expect(
      groundTruth({ "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 4" }),
    ).toBe("High");
  });

  it("is Low for BI-RADS 0, 1, 2 and 6 with density A or B", () => {
    for (const n of [0, 1, 2, 6]) {
      expect(groundTruth(mammogram({ "PS Mammogram BI-RADS": `BI-RADS ${n}` }))).toBe("Low");
    }
  });

  it("is High for density C or D whatever the BI-RADS", () => {
    expect(groundTruth(mammogram({ "PS Breast density": "C · heterogeneously dense" }))).toBe("High");
    expect(groundTruth(mammogram({ "PS Breast density": "D · extremely dense" }))).toBe("High");
  });

  it("is Low when imaging was not performed", () => {
    expect(groundTruth({ "PS Imaging performed": "Not performed" })).toBe("Low");
  });

  it("reads an answer a rule wrote as a list of one", () => {
    expect(groundTruth(mammogram({ "PS Mammogram BI-RADS": ["BI-RADS 5"] }))).toBe("High");
  });
});

describe("caseProgress", () => {
  it("waits for imaging results when nothing is recorded", () => {
    const items = caseProgress({ assessment: "submitted", imaging: "not_started", clinician: "not_started" }, {});
    expect(items.map((i) => [i.label, i.state])).toEqual([
      ["Additional assessment", "done"],
      ["Imaging results", "pending"],
      ["Clinician assessment", "pending"],
    ]);
    expect(nextPending(items)?.label).toBe("Imaging results");
  });

  it("marks imaging as not required when it was not performed", () => {
    const items = caseProgress(submitted, { "PS Imaging performed": "Not performed" });
    expect(items[1]).toEqual({ label: "Imaging", state: "na", note: "not performed" });
    expect(pendingItems(items)).toBe(0);
  });

  it("lists one item per test performed", () => {
    const items = caseProgress(submitted, mammogram({ "PS Imaging performed": "Mammogram and Ultrasound" }));
    expect(items.map((i) => [i.label, i.state])).toEqual([
      ["Additional assessment", "done"],
      ["Mammogram results", "done"],
      ["Ultrasound results", "pending"],
      ["Clinician assessment", "done"],
    ]);
  });

  it("shows a biopsy only once one was advised, and keeps the case open while it is awaited", () => {
    expect(caseProgress(submitted, mammogram({ "PS Biopsy status": "Not advised" })).map((i) => i.label)).not.toContain(
      "Biopsy result",
    );
    const items = caseProgress(submitted, mammogram({ "PS Biopsy status": "Done – result awaited" }));
    expect(items.find((i) => i.label === "Biopsy result")).toEqual({
      label: "Biopsy result",
      state: "pending",
      note: "done – result awaited",
    });
    expect(pendingItems(items)).toBe(1);
  });

  it("counts a draft as still pending", () => {
    const items = caseProgress({ assessment: "draft", imaging: "submitted", clinician: "not_started" }, mammogram());
    expect(pendingItems(items)).toBe(2);
    expect(nextPending(items)).toEqual({ label: "Additional assessment", state: "draft" });
  });

  it("keeps the case open while Imaging & reports is a draft, even with its results in", () => {
    const items = caseProgress({ assessment: "submitted", imaging: "draft", clinician: "submitted" }, mammogram());
    expect(pendingItems(items)).toBe(1);
    expect(nextPending(items)).toEqual({ label: "Imaging & reports", state: "draft" });
  });

  it("has nothing pending when every item is done", () => {
    const items = caseProgress(
      submitted,
      mammogram({ "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }),
    );
    expect(pendingItems(items)).toBe(0);
    expect(nextPending(items)).toBeNull();
  });
});
