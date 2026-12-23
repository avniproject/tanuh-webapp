import { describe, expect, it } from "vitest";
import {
  biopsyPending,
  biopsyWait,
  caseComplete,
  caseProgress,
  diagnosisToCheck,
  groundTruth,
  imagingChanges,
  imagingRecorded,
  imagingResults,
  nextPending,
  pendingItems,
  pendingNames,
  recallAdvised,
} from "./imaging";

const mammogram = (extra: Record<string, unknown> = {}) => ({
  "PS Imaging performed": "Mammogram",
  "PS Mammogram BI-RADS": "BI-RADS 1",
  "PS Breast density": "B · scattered fibroglandular",
  ...extra,
});
const submitted = { assessment: "submitted", imaging: "submitted", clinician: "submitted" } as const;

describe("imagingChanges", () => {
  it("names each answer a review depends on that differs, with what it was", () => {
    const now = mammogram({ "PS Imaging performed": "Mammogram and ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 3", "PS Breast density": null });
    expect(imagingChanges(mammogram(), now)).toEqual([
      "Imaging performed is now Mammogram and ultrasound (was Mammogram)",
      "Breast density is no longer recorded (was B · scattered fibroglandular)",
      "Ultrasound BI-RADS is now BI-RADS 3",
    ]);
  });

  it("finds nothing in files, notes, or an answer that comes back as a list of one", () => {
    expect(imagingChanges(mammogram(), mammogram({ "PS Left CC mammogram DICOM": ["x"], "PS Mammogram BI-RADS": ["BI-RADS 1"] }))).toEqual([]);
    expect(imagingChanges({}, {})).toEqual([]);
  });
});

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

describe("imagingResults", () => {
  it("sorts the results the tests performed have to bring into those that are in and those still missing", () => {
    const both = mammogram({ "PS Imaging performed": "Mammogram and ultrasound", "PS Breast density": "" });
    expect(imagingResults(both)).toEqual({ recorded: ["PS Mammogram BI-RADS"], missing: ["PS Breast density", "PS Ultrasound BI-RADS"] });
  });

  it("leaves out a result that a draft still holds of a test no longer named", () => {
    expect(imagingResults(mammogram({ "PS Imaging performed": "Ultrasound" }))).toEqual({ recorded: [], missing: ["PS Ultrasound BI-RADS"] });
    expect(imagingResults({ "PS Mammogram BI-RADS": "BI-RADS 2" })).toEqual({ recorded: [], missing: [] });
  });
});

// The answers of the live UAT forms, 22 Dec 2026.
const SUSPICIOUS = "Suspicious – biopsy advised";
const RECALL = "Incomplete – recall advised";
const review = (diagnosis: string | null, extra: Record<string, unknown> = {}) => ({
  "PS Clinician form status": "Submitted",
  ...(diagnosis ? { "PS Final diagnosis": diagnosis } : {}),
  ...extra,
});

describe("biopsyWait", () => {
  const otherDiagnoses = [null, "No abnormality", "Benign", "Probably benign", "Cancer confirmed", RECALL];
  // The Biopsy status in Imaging & reports, what is awaited by it alone, and what once the final diagnosis advises a biopsy.
  const pairs: Array<[string, Record<string, unknown>, string | null, string | null]> = [
    ["no status", {}, null, "advised_in_review"],
    ["Not advised", { "PS Biopsy status": "Not advised" }, null, "advised_in_review"],
    ["Advised – not yet done", { "PS Biopsy status": "Advised – not yet done" }, "to_be_done", "to_be_done"],
    ["Done – result awaited", { "PS Biopsy status": "Done – result awaited" }, "result_awaited", "result_awaited"],
    ["Result available, not entered", { "PS Biopsy status": "Result available" }, "result_to_enter", "result_to_enter"],
    ["Result available, entered", { "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }, null, null],
    // An answer the form may get later for a biopsy that will not happen: it ends the wait.
    ["an answer not known here", { "PS Biopsy status": "Will not be done" }, null, null],
  ];

  it.each(pairs)("with %s, follows the status, whatever other diagnosis was given", (_, imaging, byStatus) => {
    for (const diagnosis of otherDiagnoses) expect([diagnosis, biopsyWait(imaging, review(diagnosis))]).toEqual([diagnosis, byStatus]);
  });

  it.each(pairs)("with %s, counts a final diagnosis that advises a biopsy", (_, imaging, _byStatus, withDiagnosis) => {
    expect(biopsyWait(imaging, review(SUSPICIOUS))).toBe(withDiagnosis);
  });

  it("ends once a result is recorded, even with the status left at Not advised", () => {
    expect(biopsyWait({ "PS Biopsy status": "Not advised", "PS Biopsy result": "Benign" }, review(SUSPICIOUS))).toBeNull();
  });

  it("takes the diagnosis only from a submitted review", () => {
    expect(biopsyWait({}, review(SUSPICIOUS, { "PS Clinician form status": "Draft" }))).toBeNull();
    // Saved before the app recorded a status: submitted.
    expect(biopsyWait({}, { "PS Final diagnosis": SUSPICIOUS })).toBe("advised_in_review");
  });

  it("reads the diagnosis by its words, however a site writes the dash, and as a list of one", () => {
    expect(biopsyWait({}, review("Suspicious - biopsy advised"))).toBe("advised_in_review");
    expect(biopsyWait({}, { "PS Final diagnosis": [SUSPICIOUS] })).toBe("advised_in_review");
  });

  it("is what biopsyPending answers yes or no to", () => {
    expect(biopsyPending({ "PS Biopsy status": "Not advised" }, review(SUSPICIOUS))).toBe(true);
    expect(biopsyPending({ "PS Biopsy status": "Not advised" }, review("Benign"))).toBe(false);
    expect(biopsyPending({}, {})).toBe(false);
  });

  it("does not take a result left in a draft, under a status changed since, for the end of the wait", () => {
    const left = { "PS Biopsy result": "Benign", "PS Imaging form status": "Draft" };
    expect(biopsyWait(mammogram(left), review(SUSPICIOUS))).toBe("advised_in_review");
    expect(biopsyWait(mammogram({ ...left, "PS Biopsy status": "Not advised" }), review(SUSPICIOUS))).toBe("advised_in_review");
    expect(biopsyWait(mammogram({ ...left, "PS Biopsy status": "Result available" }), review(SUSPICIOUS))).toBeNull();
    expect(biopsyWait(mammogram({ ...left, "PS Imaging form status": "Submitted" }), review(SUSPICIOUS))).toBeNull();
  });
});

// 22 Dec 2026: with a result on file, a review that advised another biopsy showed nothing pending, and the app offered to complete the case.
describe("diagnosisToCheck: a biopsy result under a final diagnosis that still advises a biopsy", () => {
  const result = { "PS Biopsy status": "Result available", "PS Biopsy result": "Malignant" };

  it("is true until the diagnosis no longer advises one", () => {
    expect(diagnosisToCheck(result, review(SUSPICIOUS))).toBe(true);
    expect(diagnosisToCheck(result, review("Cancer confirmed"))).toBe(false);
    expect(diagnosisToCheck(result, review(SUSPICIOUS, { "PS Clinician form status": "Draft" }))).toBe(false);
  });

  it("is false while a biopsy is still awaited: that is said instead", () => {
    expect(diagnosisToCheck({}, review(SUSPICIOUS))).toBe(false);
    expect(diagnosisToCheck({ ...result, "PS Biopsy status": "Advised – not yet done" }, review(SUSPICIOUS))).toBe(false);
  });
});

describe("recallAdvised", () => {
  it("is true while a submitted review's final diagnosis advises a recall", () => {
    expect(recallAdvised(review(RECALL))).toBe(true);
    expect(recallAdvised(review("Incomplete - recall advised"))).toBe(true);
    expect(recallAdvised(review(SUSPICIOUS))).toBe(false);
    expect(recallAdvised(review(RECALL, { "PS Clinician form status": "Draft" }))).toBe(false);
    expect(recallAdvised({})).toBe(false);
  });
});

describe("caseComplete", () => {
  const marked = (diagnosis: string) => review(diagnosis, { "PS Case status": "Completed" });

  it("needs someone to have marked the case complete", () => {
    expect(caseComplete({}, marked("Benign"))).toBe(true);
    expect(caseComplete({}, { ...marked("Benign"), "PS Case status": ["Completed"] })).toBe(true);
    expect(caseComplete({}, review("Benign"))).toBe(false);
    expect(caseComplete({}, { ...marked("Benign"), "PS Case status": "Open" })).toBe(false);
  });

  // A case closed before this rule, or one whose reopening did not reach Avni, is still a case to work on.
  it("is not complete while a biopsy or a recall is pending, whatever its status says", () => {
    expect(caseComplete({ "PS Biopsy status": "Advised – not yet done" }, marked("Benign"))).toBe(false);
    expect(caseComplete({ "PS Biopsy status": "Not advised" }, marked(SUSPICIOUS))).toBe(false);
    expect(caseComplete({}, marked(RECALL))).toBe(false);
    expect(caseComplete({ "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }, marked(SUSPICIOUS))).toBe(true);
  });

  // A draft with a BI-RADS 5 can come up on a case that was completed before it (breastList.ts, formVisitFor).
  it("is not complete while Imaging & reports is a draft", () => {
    expect(caseComplete({ "PS Imaging form status": "Draft" }, marked("Benign"))).toBe(false);
    expect(caseComplete({ "PS Imaging form status": "Submitted" }, marked("Benign"))).toBe(true);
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

  // A draft may still hold the results of a test that is no longer named (submit.ts): they decide nothing.
  it("counts only the tests that were performed", () => {
    const ultrasound = { "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 2" };
    expect(groundTruth({ ...mammogram({ "PS Mammogram BI-RADS": "BI-RADS 5", "PS Breast density": "D · extremely dense" }), ...ultrasound })).toBe("Low");
    expect(groundTruth(mammogram({ "PS Ultrasound BI-RADS": "BI-RADS 5" }))).toBe("Low");
    expect(groundTruth(mammogram({ "PS Mammogram BI-RADS": "BI-RADS 5", "PS Imaging performed": "Not performed" }))).toBe("Low");
  });
});

describe("caseProgress", () => {
  it("waits for imaging results when nothing is recorded", () => {
    const items = caseProgress({ assessment: "submitted", imaging: "not_started", clinician: "not_started" }, {}, {});
    expect(items.map((i) => [i.label, i.state])).toEqual([
      ["Detailed assessment", "done"],
      ["Imaging results", "pending"],
      ["Clinician review", "pending"],
    ]);
    expect(nextPending(items)?.label).toBe("Imaging results");
  });

  it("marks imaging as not required when it was not performed", () => {
    const items = caseProgress(submitted, { "PS Imaging performed": "Not performed" }, {});
    expect(items[1]).toEqual({ label: "Imaging", state: "na", note: "not performed" });
    expect(pendingItems(items)).toBe(0);
  });

  it("lists one item per test performed", () => {
    const items = caseProgress(submitted, mammogram({ "PS Imaging performed": "Mammogram and Ultrasound" }), {});
    expect(items.map((i) => [i.label, i.state])).toEqual([
      ["Detailed assessment", "done"],
      ["Mammogram results", "done"],
      ["Ultrasound results", "pending"],
      ["Clinician review", "done"],
    ]);
  });

  it("shows a biopsy only once one was advised, and keeps the case open while it is awaited", () => {
    expect(caseProgress(submitted, mammogram({ "PS Biopsy status": "Not advised" }), {}).map((i) => i.label)).not.toContain(
      "Biopsy result",
    );
    const items = caseProgress(submitted, mammogram({ "PS Biopsy status": "Done – result awaited" }), {});
    expect(items.find((i) => i.label === "Biopsy result")).toEqual({
      label: "Biopsy result",
      state: "pending",
      note: "result awaited",
    });
    expect(pendingItems(items)).toBe(1);
  });

  it("names what is pending, in the order it is done, with what a draft or a biopsy still needs", () => {
    const names = (steps: Parameters<typeof caseProgress>[0], imaging: Record<string, unknown>, reviewed = {}) => pendingNames(caseProgress(steps, imaging, reviewed));
    expect(names({ assessment: "draft", imaging: "not_started", clinician: "not_started" }, {})).toBe("Detailed assessment (draft), Imaging results, Clinician review");
    expect(names(submitted, mammogram({ "PS Biopsy status": "Done – result awaited" }))).toBe("Biopsy result (result awaited)");
    expect(names(submitted, mammogram(), review(RECALL))).toBe("Recall visit (advised in the final diagnosis)");
    expect(names(submitted, mammogram())).toBe("");
  });

  it("counts a draft as still pending", () => {
    const items = caseProgress({ assessment: "draft", imaging: "submitted", clinician: "not_started" }, mammogram(), {});
    expect(pendingItems(items)).toBe(2);
    expect(nextPending(items)).toEqual({ label: "Detailed assessment", state: "draft" });
  });

  it("keeps the case open while Imaging & reports is a draft, even with its results in", () => {
    const items = caseProgress({ assessment: "submitted", imaging: "draft", clinician: "submitted" }, mammogram(), {});
    expect(pendingItems(items)).toBe(1);
    expect(nextPending(items)).toEqual({ label: "Imaging & reports", state: "draft" });
  });

  it("has nothing pending when every item is done", () => {
    const items = caseProgress(
      submitted,
      mammogram({ "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }),
      {},
    );
    expect(pendingItems(items)).toBe(0);
    expect(nextPending(items)).toBeNull();
  });

  it("keeps the case open when the final diagnosis advises a biopsy that Imaging & reports does not record", () => {
    const items = caseProgress(submitted, mammogram({ "PS Biopsy status": "Not advised" }), review(SUSPICIOUS));
    expect(nextPending(items)).toEqual({ label: "Biopsy result", state: "pending", note: "to be done" });
    expect(pendingItems(items)).toBe(1);
  });

  it("keeps the case open while the final diagnosis advises a recall, as an item of its own", () => {
    const items = caseProgress(submitted, mammogram({ "PS Biopsy status": "Not advised" }), review(RECALL));
    expect(items.map((i) => i.label)).not.toContain("Biopsy result");
    expect(nextPending(items)).toEqual({ label: "Recall visit", state: "pending", note: "advised in the final diagnosis" });
    expect(pendingItems(items)).toBe(1);
  });

  // The clinician review does not wait for a biopsy, so it is the next step while the result is awaited.
  it("names the clinician review before an awaited biopsy result", () => {
    const awaited = mammogram({ "PS Biopsy status": "Advised – not yet done" });
    for (const clinician of ["not_started", "draft"] as const) {
      const items = caseProgress({ assessment: "submitted", imaging: "submitted", clinician }, awaited, {});
      expect(nextPending(items)?.label).toBe("Clinician review");
      expect(pendingItems(items)).toBe(2);
    }
    expect(nextPending(caseProgress(submitted, awaited, {}))?.label).toBe("Biopsy result");
  });
});
