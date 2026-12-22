import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { FORM_DRAFT, FORM_STATUS_OBS } from "./breastConcepts";
import type { Draft } from "./drafts";
import type { EarlierCase } from "./breastList";
import {
  caseNotes,
  closingNote,
  earlierNote,
  formStatuses,
  openingStep,
  stepDone,
  stepLine,
  submitShown,
  unsentForms,
  type FormStatuses,
} from "./caseSteps";
import { versionOf } from "./version";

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

describe("caseNotes", () => {
  const closed = { "PS Case completed by": "Dr B", "PS Case completed on": "2026-12-20T08:00:00.000Z" };
  const suspicious = reviewed("Suspicious – biopsy advised");
  const notAdvised = { ...recorded, "PS Biopsy status": "Not advised" };

  it("says nothing on a case with nothing out of place, open or complete", () => {
    expect(caseNotes(recorded, {})).toEqual([]);
    expect(caseNotes(biopsyAwaited, benign)).toEqual([]);
    expect(caseNotes(recorded, { ...benign, ...closed, "PS Case status": "Completed" })).toEqual([]);
  });

  it("says how to put right a biopsy that only the final diagnosis advises, whichever of the two is wrong", () => {
    expect(caseNotes(notAdvised, suspicious)).toEqual([
      "The final diagnosis advises a biopsy, but Biopsy status in Imaging & reports says “Not advised”. If the diagnosis stands, correct the status there. The case stays open until a biopsy result is recorded or the final diagnosis is changed.",
    ]);
    expect(caseNotes(recorded, suspicious)).toEqual([
      "The final diagnosis advises a biopsy, but Biopsy status in Imaging & reports is not recorded. If the diagnosis stands, record it there. The case stays open until a biopsy result is recorded or the final diagnosis is changed.",
    ]);
  });

  // 22 Dec 2026: a biopsy advised again after a result showed nothing pending, and the first result had nowhere to stay.
  it("asks what a biopsy result means for a diagnosis that still advises a biopsy", () => {
    const resultIn = { ...recorded, "PS Biopsy status": "Result available", "PS Biopsy result": "4C · high suspicion" };
    const check =
      "A biopsy result is recorded, and the final diagnosis still advises a biopsy. If the result settles it, change the final diagnosis. If another biopsy is needed, first write this result in the case notes, then set Biopsy status in Imaging & reports to “Advised – not yet done”: the form holds one result at a time.";
    expect(caseNotes(resultIn, suspicious)).toEqual([check]);
    expect(caseNotes(resultIn, { ...suspicious, ...closed, "PS Case status": "Open" })).toEqual([
      "This case was marked complete and has been opened again since.",
      check,
    ]);
    expect(caseNotes(resultIn, { ...suspicious, ...closed, "PS Case status": "Completed" })).toEqual([]);
  });

  it("says how a recall ends", () => {
    expect(caseNotes(recorded, reviewed("Incomplete – recall advised"))).toEqual([
      "The final diagnosis advises a recall. The case stays open until the final diagnosis is changed.",
    ]);
  });

  it("says why a case marked complete is open again, whether or not Avni was told", () => {
    const because = "This case was marked complete. It is open again because a biopsy is pending.";
    expect(caseNotes(biopsyAwaited, { ...benign, ...closed, "PS Case status": "Open" })).toEqual([because]);
    expect(caseNotes(biopsyAwaited, { ...benign, ...closed, "PS Case status": "Completed" })).toEqual([because]);
    expect(caseNotes(notAdvised, { ...suspicious, ...closed, "PS Case status": "Completed" })[0]).toBe(because);
    expect(caseNotes(recorded, { ...reviewed("Incomplete – recall advised"), ...closed, "PS Case status": "Completed" })[0]).toBe(
      "This case was marked complete. It is open again because the final diagnosis advises a recall.",
    );
  });

  it("asks for another look once the biopsy that opened it again is settled", () => {
    const settled = { ...recorded, "PS Biopsy status": "Result available", "PS Biopsy result": "Malignant" };
    expect(caseNotes(settled, { ...benign, ...closed, "PS Case status": "Open" })).toEqual([
      "This case was marked complete and has been opened again since. Check that the final diagnosis still holds, then mark it complete.",
    ]);
  });
});

describe("earlierNote: what the newer case says of an earlier one", () => {
  const note = (needs: EarlierCase["needs"], over: Partial<EarlierCase> = {}) =>
    earlierNote({ screeningUuid: "s", caseId: "P4001BCS001", needs, hospital: "JSS Hospital", facilityPath: null, ...over }, "JSS Hospital");

  it("names the case and what it needs", () => {
    expect(note("to_be_done")).toBe("An earlier case of hers, P4001BCS001, is still waiting for a biopsy (to be done).");
    expect(note("result_awaited")).toBe("An earlier case of hers, P4001BCS001, is still waiting for a biopsy (result awaited).");
    expect(note("result_to_review")).toBe("An earlier case of hers, P4001BCS001, has a biopsy result and no submitted clinician review.");
    expect(note("imaging_to_review")).toBe("An earlier case of hers, P4001BCS001, has imaging results and no submitted clinician review.");
    expect(note("to_close")).toBe("An earlier case of hers, P4001BCS001, has a biopsy result and is not marked complete. Check its final diagnosis there.");
  });

  it("names its hospital when that is another one, and does without a Case ID it has not got", () => {
    expect(note("to_be_done", { hospital: "KMCH" })).toBe("An earlier case of hers, P4001BCS001 at KMCH, is still waiting for a biopsy (to be done).");
    expect(note("to_be_done", { hospital: "KMCH", caseId: null })).toBe("An earlier case of hers at KMCH is still waiting for a biopsy (to be done).");
    expect(note("to_be_done", { caseId: null })).toBe("An earlier case of hers is still waiting for a biopsy (to be done).");
  });
});

// 22 Dec 2026: the pop-up promised that the case moves to Completed cases, which was not so while an earlier case was open.
describe("closingNote: what marking the case complete will do", () => {
  it("says where she will be on the list", () => {
    expect(closingNote({ newest: true, earlierOpen: false })).toBe("Marking the case complete moves it to Completed cases; its forms can still be updated.");
    expect(closingNote({ newest: true, earlierOpen: true })).toBe(
      "Marking the case complete closes it; its forms can still be updated. She stays under Open cases until her earlier case is settled too.",
    );
    expect(closingNote({ newest: false, earlierOpen: false })).toBe(
      "Marking the case complete closes it; its forms can still be updated. The list goes on showing her newer case.",
    );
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
    expect(formStatuses(submitted, (k) => (k === "clinician" ? copy(null) : null))).toEqual({ assessment: "submitted", imaging: "draft", clinician: "draft" });
  });

  it("leaves a form with neither a save nor a copy not started", () => {
    expect(formStatuses(none, () => null)).toEqual({ assessment: "not_started", imaging: "not_started", clinician: "not_started" });
  });

  it("does not call a form a draft for a copy of a saved form that is gone: the page would not bring it back", () => {
    expect(formStatuses(none, () => copy("t1")).assessment).toBe("not_started");
  });
});

describe("unsentForms", () => {
  it("finds every form whose copy here is still newer than what Avni holds", () => {
    const submitted = { ...none, assessment: visit("t1"), imaging: visit("t2") };
    const copies: Record<string, Draft | null> = { assessment: copy("t0"), imaging: copy("t2"), clinician: copy(null) };
    expect(unsentForms(submitted, (k) => copies[k])).toEqual(["imaging", "clinician"]);
  });

  // 22 Dec 2026: an imaging update that opened a completed case wrote on the review, and changes to it not yet sent were dropped unseen.
  it("still finds changes to a review on which only the case's status was written since", () => {
    const review = (over: Record<string, unknown> = {}, lastModified = "t1") =>
      ({ ...visit(lastModified, { ...benign, "PS Case status": "Completed", ...over }), "Encounter type": "Breast Clinician Assessment" }) as EncounterApiResponse;
    const kept = (k: string) => (k === "clinician" ? copy(versionOf(review())) : null);
    expect(unsentForms({ ...none, clinician: review({ "PS Case status": "Open" }, "t2") }, kept)).toEqual(["clinician"]);
    expect(unsentForms({ ...none, clinician: review({ "PS Final diagnosis": "Cancer confirmed" }, "t2") }, kept)).toEqual([]);
  });

  it("finds nothing when every copy is stale or missing", () => {
    expect(unsentForms({ ...none, assessment: visit("t1") }, (k) => (k === "assessment" ? copy("t0") : null))).toEqual([]);
  });
});

describe("stepLine", () => {
  const all = statuses({ assessment: "submitted", imaging: "submitted", clinician: "submitted" });
  const line = (step: "assessment" | "imaging" | "clinician", imaging: Record<string, unknown>, review = {}, s = all, at = { inAvni: true, unsent: false }) =>
    stepLine(step, s, imaging, review, at);

  it("says where a form stands", () => {
    expect(line("assessment", {}, {}, statuses({}))).toBe("Not started");
    expect(line("clinician", {}, {}, statuses({}))).toBe("After imaging results");
    expect(line("clinician", recorded, {}, statuses({}))).toBe("Not started");
    expect(line("imaging", recorded, {}, statuses({ imaging: "draft" }))).toBe("Draft");
    expect(line("imaging", {}, {}, statuses({ imaging: "draft" }), { inAvni: false, unsent: true })).toBe("Draft · in this browser");
    expect(line("imaging", recorded)).toBe("Submitted");
  });

  it("says what a submitted Imaging & reports still waits for of a biopsy", () => {
    expect(line("imaging", { ...recorded, "PS Biopsy status": "Advised – not yet done" })).toBe("Submitted · biopsy to be done");
    expect(line("imaging", biopsyAwaited)).toBe("Submitted · biopsy result awaited");
    expect(line("imaging", { ...recorded, "PS Biopsy status": "Result available" })).toBe("Submitted · biopsy result not entered");
    expect(line("imaging", recorded, reviewed("Suspicious – biopsy advised"))).toBe("Submitted · biopsy to be done");
    expect(line("assessment", biopsyAwaited)).toBe("Submitted");
  });

  it("says that a submitted review advises a recall", () => {
    expect(line("clinician", recorded, reviewed("Incomplete – recall advised"))).toBe("Submitted · recall advised");
  });

  it("says that changes to a submitted form were not submitted", () => {
    expect(line("assessment", {}, {}, all, { inAvni: true, unsent: true })).toBe("Submitted · changes not submitted");
    expect(line("imaging", biopsyAwaited, {}, all, { inAvni: true, unsent: true })).toBe("Submitted · biopsy result awaited · changes not submitted");
  });
});
