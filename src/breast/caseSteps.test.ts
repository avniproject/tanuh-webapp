import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { FORM_DRAFT, FORM_STATUS_OBS } from "./breastConcepts";
import type { Draft } from "./drafts";
import { formStatuses, openingStep, stepDone, submitShown, unsavedFormOf, type FormStatuses } from "./caseSteps";

const recorded = { "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 1", "PS Breast density": "B · scattered fibroglandular" };
const biopsyAwaited = { ...recorded, "PS Biopsy status": "Done – result awaited" };
const reviewed = (diagnosis: string) => ({ "PS Clinician form status": "Submitted", "PS Final diagnosis": diagnosis });
const benign = reviewed("Benign");
const statuses = (s: Partial<FormStatuses>): FormStatuses => ({ assessment: "not_started", imaging: "not_started", clinician: "not_started", ...s });
const visit = (lastModified: string, obs: Record<string, unknown> = {}) =>
  ({ ID: "v", observations: obs, audit: { "Last modified at": lastModified } }) as unknown as EncounterApiResponse;
const none = { assessment: null, imaging: null, clinician: null };
const copy = (basedOn: string | null): Draft => ({ answers: { a: 1 }, savedAt: "2026-12-21T10:00:00Z", basedOn });

describe("openingStep", () => {
  it("opens a case nobody has worked on at the screening", () => {
    expect(openingStep(statuses({}), {}, {}, null)).toBe("responses");
  });

  it("opens at Imaging & reports once the detailed assessment is submitted", () => {
    expect(openingStep(statuses({ assessment: "submitted" }), {}, {}, null)).toBe("imaging");
  });

  it("opens a form left as a draft", () => {
    expect(openingStep(statuses({ assessment: "draft" }), {}, {}, null)).toBe("assessment");
    expect(openingStep(statuses({ assessment: "submitted", imaging: "draft" }), {}, {}, null)).toBe("imaging");
  });

  it("opens the draft even when an earlier form was never started", () => {
    expect(openingStep(statuses({ imaging: "draft" }), {}, {}, null)).toBe("imaging");
  });

  it("opens a submitted form that has changes kept in this browser", () => {
    const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
    expect(openingStep(all, recorded, {}, "assessment")).toBe("assessment");
  });

  it("stays at Imaging & reports while its results are not all in", () => {
    const s = statuses({ assessment: "submitted", imaging: "submitted" });
    expect(openingStep(s, { "PS Imaging performed": "Mammogram" }, {}, null)).toBe("imaging");
  });

  it("opens the clinician review once imaging results are in", () => {
    expect(openingStep(statuses({ assessment: "submitted", imaging: "submitted" }), recorded, {}, null)).toBe("clinician");
  });

  it("goes back to Imaging & reports when only a biopsy result is awaited", () => {
    const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
    expect(openingStep(all, biopsyAwaited, benign, null)).toBe("imaging");
  });

  it("goes to Imaging & reports when only the final diagnosis advises a biopsy: its status is corrected there", () => {
    const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
    expect(openingStep(all, recorded, reviewed("Suspicious – biopsy advised"), null)).toBe("imaging");
  });

  it("opens the clinician review while a recall is advised: the diagnosis is changed there once she is back", () => {
    const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
    expect(openingStep(all, recorded, reviewed("Incomplete – recall advised"), null)).toBe("clinician");
  });

  it("opens the clinician review when every form is submitted and nothing is awaited", () => {
    const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
    expect(openingStep(all, recorded, {}, null)).toBe("clinician");
  });
});

describe("stepDone", () => {
  it("counts the screening as done: the field worker finished it on the phone", () => {
    expect(stepDone("responses", statuses({}), {}, {})).toBe(true);
  });

  it("counts a form as done only once it is submitted", () => {
    expect(stepDone("assessment", statuses({ assessment: "submitted" }), {}, {})).toBe(true);
    expect(stepDone("assessment", statuses({ assessment: "draft" }), {}, {})).toBe(false);
    expect(stepDone("clinician", statuses({ clinician: "not_started" }), {}, {})).toBe(false);
    expect(stepDone("clinician", statuses({ clinician: "submitted" }), recorded, {})).toBe(true);
  });

  it("does not count Imaging & reports as done while a draft, or while results or a biopsy result are awaited", () => {
    expect(stepDone("imaging", statuses({ imaging: "draft" }), recorded, {})).toBe(false);
    expect(stepDone("imaging", statuses({ imaging: "submitted" }), { "PS Imaging performed": "Mammogram" }, {})).toBe(false);
    expect(stepDone("imaging", statuses({ imaging: "submitted" }), biopsyAwaited, {})).toBe(false);
    expect(stepDone("imaging", statuses({ imaging: "submitted" }), recorded, {})).toBe(true);
    expect(stepDone("imaging", statuses({ imaging: "submitted" }), { "PS Imaging performed": "Not performed" }, {})).toBe(true);
  });

  it("does not count Imaging & reports as done while the final diagnosis advises a biopsy it does not record", () => {
    const all = statuses({ imaging: "submitted", clinician: "submitted" });
    const suspicious = reviewed("Suspicious – biopsy advised");
    expect(stepDone("imaging", all, recorded, suspicious)).toBe(false);
    expect(stepDone("clinician", all, recorded, suspicious)).toBe(true);
  });

  it("does not count the clinician review as done while it advises a recall", () => {
    const all = statuses({ imaging: "submitted", clinician: "submitted" });
    expect(stepDone("clinician", all, recorded, reviewed("Incomplete – recall advised"))).toBe(false);
    expect(stepDone("imaging", all, recorded, reviewed("Incomplete – recall advised"))).toBe(true);
    expect(stepDone("clinician", all, recorded, benign)).toBe(true);
  });
});

describe("submitShown", () => {
  it("always shows Submit on a form not yet submitted", () => {
    expect(submitShown("not_started", false)).toBe(true);
    expect(submitShown("draft", false)).toBe(true);
  });

  it("shows Update on a submitted form only once an answer is changed", () => {
    expect(submitShown("submitted", false)).toBe(false);
    expect(submitShown("submitted", true)).toBe(true);
  });
});

describe("formStatuses", () => {
  it("takes a saved form's own status and makes an unsaved form with a copy here a draft", () => {
    const submitted = { ...none, assessment: visit("t1"), imaging: visit("t2", { [FORM_STATUS_OBS.imaging]: FORM_DRAFT }) };
    expect(formStatuses(submitted, (k) => k === "clinician")).toEqual({ assessment: "submitted", imaging: "draft", clinician: "draft" });
  });

  it("leaves a form with neither a save nor a copy not started", () => {
    expect(formStatuses(none, () => false)).toEqual({ assessment: "not_started", imaging: "not_started", clinician: "not_started" });
  });
});

describe("unsavedFormOf", () => {
  it("finds the first form whose copy here is still newer than what Avni holds", () => {
    const submitted = { ...none, assessment: visit("t1"), imaging: visit("t2") };
    const copies: Record<string, Draft | null> = { assessment: copy("t0"), imaging: copy("t2"), clinician: null };
    expect(unsavedFormOf(submitted, (k) => copies[k])).toBe("imaging");
  });

  it("finds nothing when every copy is stale or missing", () => {
    expect(unsavedFormOf({ ...none, assessment: visit("t1") }, (k) => (k === "assessment" ? copy("t0") : null))).toBeNull();
  });

  it("counts a copy of a form never saved", () => {
    expect(unsavedFormOf(none, (k) => (k === "clinician" ? copy(null) : null))).toBe("clinician");
  });
});
