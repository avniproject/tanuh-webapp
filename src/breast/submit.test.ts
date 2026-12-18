import { addDays, endOfDay, startOfDay } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import clinicianJson from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingJson from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import { allElements, parseForm } from "@/forms/engine/formDef";
import type { FormView } from "@/forms/engine/formState";
import { buildSubmission, completeFailure, submitClinicianForm, type SubmitDeps, type SubmitInput } from "./submit";

const form = parseForm(clinicianJson);
const [classification, notes] = allElements(form);
const view: FormView = {
  answers: { [classification.concept.uuid]: classification.concept.answers[0].uuid, [notes.concept.uuid]: "Seen today." },
  statuses: new Map(),
};
const enc = (over: Partial<EncounterApiResponse>): EncounterApiResponse => ({
  ID: "x",
  "Subject ID": "woman",
  "Subject external ID": null,
  "Subject type": "Patient",
  Voided: false,
  "External ID": null,
  "Encounter type": "Breast Clinician Assessment",
  "Encounter date time": null,
  "Earliest scheduled date": null,
  "Max scheduled date": null,
  "Cancel date time": null,
  observations: {},
  ...over,
});
const subject = { ID: "woman", observations: { "Patient ID": "P4001" } } as unknown as SubjectApiResponse;
const screening = enc({ ID: "scr-1", "Encounter type": "Breast Cancer Screening", "Encounter date time": "2026-11-20T05:00:00.000Z" });
const now = new Date("2026-11-23T08:00:00.000Z");
const input = (over: Partial<SubmitInput> = {}): SubmitInput => ({
  formKey: "clinician",
  mode: "submit",
  form,
  view,
  subject,
  screening,
  existing: null,
  siblings: [],
  openClinicianVisit: false,
  placeUuids: new Set<string>(),
  loaded: { answers: {}, unmapped: new Set<string>() },
  now,
  ...over,
});

describe("buildSubmission", () => {
  it("creates a new visit on the woman, dated now, with its Encounter ID and answers by name", () => {
    const sub = buildSubmission(input());
    expect(sub.kind).toBe("create");
    expect(sub.body).toMatchObject({
      "Encounter type": "Breast Clinician Assessment",
      "Subject ID": "woman",
      "Encounter date time": now.toISOString(),
      "External ID": "breast-clinician-scr-1",
    });
    expect(sub.body.observations).toEqual({
      "PS Clinician risk classification": classification.concept.answers[0].name,
      "PS Clinician case notes": "Seen today.",
      "Encounter ID": "P4001BCL001",
      "PS Clinician form status": "Submitted",
    });
  });

  it("completes a visit that was booked as a partial update: its dates are left alone, it is numbered after earlier ones", () => {
    const booked = enc({ ID: "booked", "Earliest scheduled date": "2026-11-22T00:00:00.000Z", "Max scheduled date": "2026-11-29T00:00:00.000Z" });
    const earlier = enc({ ID: "old", "Encounter date time": "2026-10-01T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001" } });
    const sub = buildSubmission(input({ existing: booked, siblings: [earlier, booked] }));
    expect(sub).toMatchObject({ kind: "patch", uuid: "booked" });
    expect(sub.body).not.toHaveProperty("Earliest scheduled date");
    expect(sub.body).not.toHaveProperty("Max scheduled date");
    expect(sub.body).not.toHaveProperty("External ID");
    expect(sub.body["Encounter date time"]).toBe(now.toISOString());
    expect(sub.body.observations["Encounter ID"]).toBe("P4001BCL002");
  });

  it("updates a submitted visit in place, keeping its date and its Encounter ID", () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z", observations: { "Encounter ID": "P4001BCL001" } });
    const sub = buildSubmission(input({ existing: done, siblings: [done] }));
    expect(sub).toMatchObject({ kind: "patch", uuid: "done" });
    expect(sub.body["Encounter date time"]).toBe("2026-11-21T09:00:00.000Z");
    expect(sub.body.observations["Encounter ID"]).toBe("P4001BCL001");
  });

  it("on an update, clears a question the clinician emptied and leaves alone anything the form does not list", () => {
    const done = enc({
      ID: "done",
      "Encounter date time": "2026-11-21T09:00:00.000Z",
      observations: { "PS Clinician case notes": "Old notes", "A question since removed from the form": "kept in Avni" },
    });
    const emptied: FormView = { answers: { [classification.concept.uuid]: classification.concept.answers[0].uuid }, statuses: new Map() };
    const { body } = buildSubmission(input({ existing: done, siblings: [done], view: emptied }));
    expect(body.observations["PS Clinician case notes"]).toBeNull();
    expect(body.observations).not.toHaveProperty("A question since removed from the form");
  });

  it("on an update, does not clear the saved answer of a question whose rule failed", () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z", observations: { "PS Clinician case notes": "Old notes" } });
    const failed: FormView = {
      answers: { [classification.concept.uuid]: classification.concept.answers[0].uuid },
      statuses: new Map([[notes.uuid, { visible: false, value: null, hiddenAnswers: [], errors: [], failed: true }]]),
    };
    const { body } = buildSubmission(input({ existing: done, siblings: [done], view: failed }));
    expect(body.observations).not.toHaveProperty("PS Clinician case notes");
  });

  it("on an update, leaves alone a question whose saved answer the portal could not read in full, unless she changed it", () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    const loaded = { answers: { [notes.concept.uuid]: "Seen today." }, unmapped: new Set([notes.concept.uuid, classification.concept.uuid]) };
    const untouched = buildSubmission(input({ existing: done, siblings: [done], loaded, view: { answers: { [notes.concept.uuid]: "Seen today." }, statuses: new Map() } }));
    expect(untouched.body.observations).not.toHaveProperty("PS Clinician case notes");
    expect(untouched.body.observations).not.toHaveProperty("PS Clinician risk classification");
    const changed = buildSubmission(input({ existing: done, siblings: [done], loaded, view: { answers: { [notes.concept.uuid]: "Seen again." }, statuses: new Map() } }));
    expect(changed.body.observations["PS Clinician case notes"]).toBe("Seen again.");
  });

  it("sends a hospital only as one of the listed places, never as the name Avni displayed", () => {
    const place = { ...notes, concept: { ...notes.concept, uuid: "loc", name: "PS Institution", dataType: "Location" }, uuid: "loc-el", mandatory: false };
    const withPlace = { ...form, pages: [{ ...form.pages[0], elements: [...form.pages[0].elements, place] }] };
    const answers = { ...view.answers };
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    const shown = buildSubmission(input({ form: withPlace, existing: done, view: { answers: { ...answers, loc: "Devanahalli MC" }, statuses: new Map() } }));
    expect(shown.body.observations).not.toHaveProperty("PS Institution");
    const picked = buildSubmission(
      input({ form: withPlace, existing: done, placeUuids: new Set(["h1"]), view: { answers: { ...answers, loc: "h1" }, statuses: new Map() } }),
    );
    expect(picked.body.observations["PS Institution"]).toBe("h1");
  });

  it("writes no Encounter ID for a woman with no Patient ID", () => {
    const { body } = buildSubmission(input({ subject: { ID: "woman", observations: {} } as unknown as SubjectApiResponse }));
    expect(body.observations).not.toHaveProperty("Encounter ID");
  });
});

describe("submitClinicianForm", () => {
  const deps = (over: Partial<SubmitDeps> = {}): SubmitDeps => ({
    create: vi.fn().mockResolvedValue(enc({ ID: "saved" })),
    patch: vi.fn().mockResolvedValue(enc({ ID: "saved" })),
    findSubmitted: vi.fn().mockResolvedValue(null),
    findBooked: vi.fn().mockResolvedValue(null),
    clinicianVisitExists: vi.fn().mockResolvedValue(false),
    schedule: vi.fn().mockResolvedValue(undefined),
    onSaved: vi.fn(),
    ...over,
  });

  it("creates a new visit, then clears the draft", async () => {
    const d = deps();
    const result = await submitClinicianForm(input(), d);
    expect(result).toEqual({ ok: true, warning: null });
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(d.patch).not.toHaveBeenCalled();
    expect(d.onSaved).toHaveBeenCalledTimes(1);
    expect(d.schedule).not.toHaveBeenCalled();
  });

  it("refuses to create over a form someone has submitted since the page was opened", async () => {
    const d = deps({ findSubmitted: vi.fn().mockResolvedValue(enc({ ID: "theirs", "Encounter date time": "2026-11-22T00:00:00.000Z" })) });
    const result = await submitClinicianForm(input(), d);
    expect(result).toEqual({
      ok: false,
      stale: true,
      message: "This form was saved by someone else, or in another tab, after you opened this page. Your answers were not saved and are no longer shown. The page now shows the saved form; enter your changes again.",
    });
    expect(d.create).not.toHaveBeenCalled();
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("updates an existing visit through the partial update, never the full replace", async () => {
    const d = deps();
    await submitClinicianForm(input({ existing: enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" }) }), d);
    expect(d.patch).toHaveBeenCalledWith("done", expect.objectContaining({ "Encounter type": "Breast Clinician Assessment" }));
    expect(d.create).not.toHaveBeenCalled();
  });

  it("keeps the draft and says why when the save fails, so the clinician can try again", async () => {
    const d = deps({ create: vi.fn().mockRejectedValue(Object.assign(new Error("Network Error"), { isAxiosError: true })) });
    const result = await submitClinicianForm(input(), d);
    expect(result).toEqual({ ok: false, message: "No connection: the form was not saved. Your changes are kept in this browser; try again." });
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("tells a clinician whose session ended to reload, which keeps the draft, and not to sign out, which clears it", async () => {
    const error = Object.assign(new Error("401"), { isAxiosError: true, response: { status: 401, data: {} } });
    const result = await submitClinicianForm(input(), deps({ create: vi.fn().mockRejectedValue(error) }));
    expect(result).toEqual({
      ok: false,
      message:
        "Your sign-in has ended and the form was not saved. Reload this page and sign in again: your changes are kept in this browser and come back, unless someone else saves this form first. Do not use Sign out: it deletes forms not yet saved.",
    });
  });

  it("says the same when the sign-in ended before the save was sent", async () => {
    const { SignInEnded } = await import("@/auth/signInEnded");
    const result = await submitClinicianForm(input(), deps({ create: vi.fn().mockRejectedValue(new SignInEnded("NO_ID_TOKEN")) }));
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^Your sign-in has ended and the form was not saved\. Reload this page/) });
    expect(completeFailure(new SignInEnded("NO_ID_TOKEN")).text).toMatch(/^Your sign-in has ended and the case was not marked complete/);
  });

  it("books the Clinician Assessment after a new additional assessment, due today and overdue after seven days, in local time", async () => {
    const d = deps();
    await submitClinicianForm(input({ formKey: "assessment" }), d);
    expect(d.schedule).toHaveBeenCalledWith({
      encounterType: { name: "Breast Clinician Assessment", uuid: "41c01d89-08b3-5db7-8274-01cf06018a39" },
      subjectId: "woman",
      earliestVisitDateTime: startOfDay(now).toISOString(),
      maxVisitDateTime: endOfDay(addDays(startOfDay(now), 7)).toISOString(),
    });
    const open = deps();
    await submitClinicianForm(input({ formKey: "assessment", openClinicianVisit: true }), open);
    expect(open.schedule).not.toHaveBeenCalled();
  });

  it("fills in a visit booked after the page was opened, instead of creating a second one", async () => {
    // A colleague submitted the Additional assessment meanwhile, which booked this Clinician Assessment.
    const booked = enc({ ID: "booked-since", "Encounter date time": null as unknown as string });
    const d = deps({ findBooked: vi.fn().mockResolvedValue(booked) });
    const result = await submitClinicianForm(input(), d);
    expect(result.ok).toBe(true);
    expect(d.create).not.toHaveBeenCalled();
    expect(d.patch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.patch).mock.calls[0][0]).toBe("booked-since");
  });

  it("books no second Clinician Assessment when one was booked or saved after the page was opened", async () => {
    const d = deps({ clinicianVisitExists: vi.fn().mockResolvedValue(true) });
    const result = await submitClinicianForm(input({ formKey: "assessment" }), d);
    expect(result).toEqual({ ok: true, warning: null });
    expect(d.schedule).not.toHaveBeenCalled();
  });

  it("still counts the form as saved when only the booking fails, and says so", async () => {
    const d = deps({ schedule: vi.fn().mockRejectedValue(new Error("outside catchment")) });
    const result = await submitClinicianForm(input({ formKey: "assessment" }), d);
    expect(result).toEqual({
      ok: true,
      warning: "Saved. The clinician assessment visit could not be scheduled (outside catchment); it can still be filled in here.",
    });
    expect(d.onSaved).toHaveBeenCalled();
  });
});

// PE-317
describe("drafts kept in Avni", () => {
  const status = (over: Partial<SubmitInput>) => buildSubmission(input(over)).body.observations["PS Clinician form status"];
  const saved = (observations: Record<string, unknown>) =>
    enc({ ID: "saved", "Encounter date time": "2026-11-22T00:00:00.000Z", observations });

  it("saves a new form as a draft, or as submitted, by the button pressed", () => {
    expect(status({ mode: "draft" })).toBe("Draft");
    expect(status({ mode: "submit" })).toBe("Submitted");
  });

  it("submits a form that was a draft, and keeps a draft a draft", () => {
    const draft = saved({ "PS Clinician form status": "Draft" });
    expect(status({ mode: "draft", existing: draft })).toBe("Draft");
    expect(status({ mode: "submit", existing: draft })).toBe("Submitted");
  });

  it("never turns a submitted form back into a draft", () => {
    expect(status({ mode: "draft", existing: saved({ "PS Clinician form status": "Submitted" }) })).toBe("Submitted");
    // Submitted before the app recorded a status at all.
    expect(status({ mode: "draft", existing: saved({}) })).toBe("Submitted");
  });

  it("books the Clinician Assessment when the additional assessment is submitted, not at a draft", async () => {
    const deps = (): SubmitDeps => ({
      create: vi.fn().mockResolvedValue(enc({})),
      patch: vi.fn().mockResolvedValue(enc({})),
      findSubmitted: vi.fn().mockResolvedValue(null),
      findBooked: vi.fn().mockResolvedValue(null),
      clinicianVisitExists: vi.fn().mockResolvedValue(false),
      schedule: vi.fn().mockResolvedValue(undefined),
      onSaved: vi.fn(),
    });
    const atDraft = deps();
    await submitClinicianForm(input({ formKey: "assessment", mode: "draft" }), atDraft);
    expect(atDraft.schedule).not.toHaveBeenCalled();
    const fromDraft = deps();
    const draft = enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": "Draft" } });
    await submitClinicianForm(input({ formKey: "assessment", mode: "submit", existing: draft }), fromDraft);
    expect(fromDraft.schedule).toHaveBeenCalledTimes(1);
    const again = deps();
    const done = { ...draft, observations: { "PS Assessment form status": "Submitted" } };
    await submitClinicianForm(input({ formKey: "assessment", mode: "submit", existing: done }), again);
    expect(again.schedule).not.toHaveBeenCalled();
  });

  it("refuses an update when a colleague changed the form after the page was opened", async () => {
    const opened = { ...saved({}), audit: { "Last modified at": "2026-11-22T00:00:00.000Z" } };
    const since = { ...saved({}), audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "radiology.desk" } };
    const patch = vi.fn();
    const result = await submitClinicianForm(input({ existing: opened }), {
      create: vi.fn(),
      patch,
      findSubmitted: vi.fn().mockResolvedValue(since),
      findBooked: vi.fn().mockResolvedValue(null),
      clinicianVisitExists: vi.fn().mockResolvedValue(false),
      schedule: vi.fn(),
      onSaved: vi.fn(),
    });
    expect(result).toMatchObject({ ok: false, stale: true });
    expect((result as { message: string }).message).toContain("radiology.desk");
    expect(patch).not.toHaveBeenCalled();
  });

  it("refuses to save over a booked visit that a colleague saved after the page was opened", async () => {
    const booked = { ...enc({ ID: "booked", "Earliest scheduled date": "2026-11-21T00:00:00.000Z" }), audit: { "Last modified at": "2026-11-21T00:00:00.000Z" } };
    const since = {
      ...booked,
      "Encounter date time": "2026-11-23T07:00:00.000Z",
      observations: { "PS Clinician form status": "Submitted" },
      audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "radiology.desk" },
    };
    const patch = vi.fn();
    const result = await submitClinicianForm(input({ mode: "draft", existing: booked }), {
      create: vi.fn(),
      patch,
      findSubmitted: vi.fn().mockResolvedValue(since),
      findBooked: vi.fn().mockResolvedValue(null),
      clinicianVisitExists: vi.fn().mockResolvedValue(false),
      schedule: vi.fn(),
      onSaved: vi.fn(),
    });
    expect(result).toMatchObject({ ok: false, stale: true });
    expect((result as { message: string }).message).toContain("radiology.desk");
    expect(patch).not.toHaveBeenCalled();
  });

  it("completes a booked visit nobody has saved yet", async () => {
    const booked = { ...enc({ ID: "booked", "Earliest scheduled date": "2026-11-21T00:00:00.000Z" }), audit: { "Last modified at": "2026-11-21T00:00:00.000Z" } };
    const patch = vi.fn().mockResolvedValue(enc({}));
    const result = await submitClinicianForm(input({ existing: booked }), {
      create: vi.fn(),
      patch,
      findSubmitted: vi.fn().mockResolvedValue(null),
      findBooked: vi.fn().mockResolvedValue(null),
      clinicianVisitExists: vi.fn().mockResolvedValue(false),
      schedule: vi.fn(),
      onSaved: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it("updates when nobody else has changed the form", async () => {
    const opened = { ...saved({}), audit: { "Last modified at": "2026-11-22T00:00:00.000Z" } };
    const patch = vi.fn().mockResolvedValue(enc({}));
    const result = await submitClinicianForm(input({ existing: opened }), {
      create: vi.fn(),
      patch,
      findSubmitted: vi.fn().mockResolvedValue(opened),
      findBooked: vi.fn().mockResolvedValue(null),
      clinicianVisitExists: vi.fn().mockResolvedValue(false),
      schedule: vi.fn(),
      onSaved: vi.fn(),
    });
    expect(result.ok).toBe(true);
    expect(patch).toHaveBeenCalledTimes(1);
  });
});

describe("the imaging form", () => {
  const imagingForm = parseForm(imagingJson);
  const el = (name: string) => allElements(imagingForm).find((e) => e.concept.name === name)!;
  const coded = (name: string, answer: string) => ({ [el(name).concept.uuid]: el(name).concept.answers.find((a) => a.name === answer)!.uuid });
  const file = "https://bucket.s3.ap-south-1.amazonaws.com/org/left.dcm";
  const imagingView = (answers: FormView["answers"]): FormView => ({ answers, statuses: new Map() });
  const imaging = (answers: FormView["answers"], over: Partial<SubmitInput> = {}) =>
    buildSubmission(input({ formKey: "imaging", form: imagingForm, view: imagingView(answers), ...over })).body.observations;

  it("does not show the answers the app writes itself", () => {
    const names = allElements(imagingForm).map((e) => e.concept.name);
    expect(names).not.toContain("PS Ground truth outcome");
    expect(names).not.toContain("PS Imaging form status");
    expect(names).toHaveLength(17);
  });

  it("saves results, files by side, the ground truth and its number", () => {
    const obs = imaging({
      ...coded("PS Imaging performed", "Mammogram"),
      ...coded("PS Mammogram BI-RADS", "BI-RADS 4"),
      ...coded("PS Breast density", "B · scattered fibroglandular"),
      ...coded("PS Biopsy status", "Done – result awaited"),
      [el("PS Left CC mammogram DICOM").concept.uuid]: [file],
    });
    expect(obs).toMatchObject({
      "PS Imaging performed": "Mammogram",
      "PS Mammogram BI-RADS": "BI-RADS 4",
      "PS Left CC mammogram DICOM": [file],
      "PS Ground truth outcome": "High",
      "PS Imaging form status": "Submitted",
      "Encounter ID": "P4001BIR001",
    });
    expect(obs).not.toHaveProperty("PS Right CC mammogram DICOM");
  });

  it("leaves the saved ground truth alone when an answer it is worked out from could not be read", () => {
    const savedVisit = enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: {} });
    const answers = { ...coded("PS Imaging performed", "Mammogram"), ...coded("PS Mammogram BI-RADS", "BI-RADS 4"), ...coded("PS Breast density", "B · scattered fibroglandular") };
    const birads = el("PS Mammogram BI-RADS").concept.uuid;
    // BI-RADS was saved with an answer the app does not know, and was not changed here.
    const loaded = { answers, unmapped: new Set([birads]) };
    expect(imaging(answers, { existing: savedVisit, loaded, mode: "draft" })).not.toHaveProperty("PS Ground truth outcome");
    // With every answer read, it is worked out as before.
    expect(imaging(answers, { existing: savedVisit })["PS Ground truth outcome"]).toBe("High");
  });

  it("records a low ground truth, and none before imaging is said", () => {
    expect(imaging({ ...coded("PS Imaging performed", "Not performed") })["PS Ground truth outcome"]).toBe("Low");
    expect(imaging({ ...coded("PS Biopsy status", "Not advised") }, { mode: "draft" })).not.toHaveProperty("PS Ground truth outcome");
  });

  it("removes a file answer when its last file was removed from a saved form", () => {
    const savedVisit = enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: {} });
    const obs = imaging({ ...coded("PS Imaging performed", "Mammogram") }, { existing: savedVisit });
    expect(obs["PS Left CC mammogram DICOM"]).toBeNull();
    expect(obs["PS Imaging form status"]).toBe("Submitted");
  });
});

describe("completeFailure", () => {
  const refused = (status: number) => ({ isAxiosError: true, response: { status, data: "" } });

  it("says nothing was changed only when Avni answered with a refusal", () => {
    expect(completeFailure(refused(409))).toEqual({
      text: "The case could not be marked complete (error 409). Nothing was changed. Try again; if it fails again, report it.",
      reload: false,
    });
  });

  it("reloads when no answer came, since the change may have been saved", () => {
    const noAnswer = completeFailure({ isAxiosError: true });
    expect(noAnswer.reload).toBe(true);
    expect(noAnswer.text).not.toMatch(/Nothing was changed/);
    expect(noAnswer.text).toBe(
      "The server did not confirm the change, so the case may have been marked complete. The page now shows what was saved; if the case is still open, try again.",
    );
    // A server error is an answer, but not a confirmation: the same line, true for both.
    expect(completeFailure(refused(502))).toEqual(noAnswer);
  });

  it("asks for a new sign-in without Sign out when the session has ended", () => {
    expect(completeFailure(refused(401)).text).toMatch(/Reload this page and sign in again.*Do not use Sign out/);
  });
});
