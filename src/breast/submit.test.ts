import { addDays, endOfDay, startOfDay } from "date-fns";
import { describe, expect, it, vi } from "vitest";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import { SignInEnded } from "@/auth/signInEnded";
import riskJson from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import screeningJson from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import clinicianJson from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingJson from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import { allElements, parseForm, type FormDef } from "@/forms/engine/formDef";
import { evaluate, type FormView } from "@/forms/engine/formState";
import { answered, fakeAvni, lostReply as lost, turnedAway } from "./__fixtures__/fakeAvni";
import { BREAST_VISITS, type ClinicianFormKey } from "./breastConcepts";
import { buildSubmission, completeFailure, submitClinicianForm, type SubmitDeps, type SubmitInput } from "./submit";

const form = parseForm(clinicianJson);
const [classification, notes, finalDiagnosis] = allElements(form);
/** A form as the screen hands it over: every question shown, unless `statuses` says otherwise. */
const viewOf = (answers: FormView["answers"], statuses: FormView["statuses"] = new Map()): FormView => ({ answers, statuses, kept: answers });
const view = viewOf({ [classification.concept.uuid]: classification.concept.answers[0].uuid, [notes.concept.uuid]: "Seen today." });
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
const referral = (ID: string, on: string) =>
  enc({ ID, "Encounter type": "Breast Cancer Screening", "Encounter date time": on, observations: { "PS Refer for breast care": "Yes" } });
const screening = referral("scr-1", "2026-11-20T05:00:00.000Z");
const now = new Date("2026-11-23T08:00:00.000Z");
/** A Detailed assessment draft that has JSS Hospital in Avni, saved again with this pick. */
const hospitalPick = (picked: string): Partial<SubmitInput> => {
  const risk = parseForm(riskJson);
  const institution = allElements(risk).find((e) => e.concept.name === "PS Institution")!.concept.uuid;
  const existing = enc({
    ID: "a",
    "External ID": "breast-assessment-scr-1",
    "Encounter type": "Breast Cancer Risk Assessment",
    "Encounter date time": "2026-11-22T00:00:00.000Z",
    observations: { "PS Assessment form status": "Draft", "Encounter ID": "P4001BRA001", "PS Institution": { "Mammography Centre": "JSS Hospital", District: "Mysuru" } },
    audit: { "Last modified at": "2026-11-22T00:00:00.000Z", "Last modified by": "dr.one" },
  });
  const read = viewOf({ [institution]: "JSS Hospital" });
  return {
    formKey: "assessment",
    mode: "draft",
    form: risk,
    existing,
    siblings: [existing],
    places: new Map([["jss", "JSS Hospital"], ["kmch", "KMCH"]]),
    loaded: { answers: read.answers, unmapped: new Set() },
    saved: read,
    view: viewOf({ [institution]: picked }),
  };
};
const input = (over: Partial<SubmitInput> = {}): SubmitInput => ({
  formKey: "clinician",
  mode: "submit",
  form,
  view,
  subject,
  screening,
  screenings: [screening],
  existing: null,
  siblings: [],
  openClinicianVisit: false,
  imagingVisit: null,
  places: new Map<string, string>(),
  loaded: { answers: {}, unmapped: new Set<string>() },
  saved: null,
  now,
  me: "dr.one",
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

  // Left as it is, the mark would say of every later save that somebody had just discarded the form.
  it("gives a discarded draft that somebody filled in since a reference of its own again", () => {
    const filled = enc({ ID: "f", "External ID": "discarded-f", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Clinician form status": "Draft", "PS Clinician case notes": "From the phone." } });
    expect(buildSubmission(input({ existing: filled })).body["External ID"]).toBe("breast-clinician-scr-1-f");
  });

  it("completes a visit that was booked as a partial update: its dates are left alone, it is numbered after earlier ones, and it names its screening", () => {
    const booked = enc({ ID: "booked", "Earliest scheduled date": "2026-11-22T00:00:00.000Z", "Max scheduled date": "2026-11-29T00:00:00.000Z" });
    const earlier = enc({ ID: "old", "Encounter date time": "2026-10-01T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001" } });
    const sub = buildSubmission(input({ existing: booked, siblings: [earlier, booked] }));
    expect(sub).toMatchObject({ kind: "patch", uuid: "booked" });
    expect(sub.body).not.toHaveProperty("Earliest scheduled date");
    expect(sub.body).not.toHaveProperty("Max scheduled date");
    // With the visit's own id: Avni refuses a second visit with a reference it has already, a deleted one's included.
    expect(sub.body["External ID"]).toBe("breast-clinician-scr-1-booked");
    expect(sub.body["Encounter date time"]).toBe(now.toISOString());
    expect(sub.body.observations["Encounter ID"]).toBe("P4001BCL002");
  });

  it("never changes a reference the visit already has", () => {
    const own = enc({ ID: "done", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    expect(buildSubmission(input({ existing: own })).body).not.toHaveProperty("External ID");
  });

  it("gives a form a new reference when the screening it named is no longer a case, and keeps one that is not the app's", () => {
    const moved = enc({ ID: "done", "External ID": "breast-clinician-scr-gone", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    expect(buildSubmission(input({ existing: moved })).body["External ID"]).toBe("breast-clinician-scr-1-done");
    expect(buildSubmission(input({ existing: { ...moved, "External ID": "ABC-123" } })).body).not.toHaveProperty("External ID");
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
    const emptied = viewOf({ [classification.concept.uuid]: classification.concept.answers[0].uuid });
    const { body } = buildSubmission(input({ existing: done, siblings: [done], view: emptied }));
    expect(body.observations["PS Clinician case notes"]).toBeNull();
    expect(body.observations).not.toHaveProperty("A question since removed from the form");
  });

  it("on an update, does not clear the saved answer of a question whose rule failed", () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z", observations: { "PS Clinician case notes": "Old notes" } });
    const failed = viewOf(
      { [classification.concept.uuid]: classification.concept.answers[0].uuid },
      new Map([[notes.uuid, { visible: false, value: null, hiddenAnswers: [], errors: [], failed: true }]]),
    );
    const { body } = buildSubmission(input({ existing: done, siblings: [done], view: failed }));
    expect(body.observations).not.toHaveProperty("PS Clinician case notes");
  });

  it("on an update, leaves alone a question whose saved answer the portal could not read in full, unless she changed it", () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    const loaded = { answers: { [notes.concept.uuid]: "Seen today." }, unmapped: new Set([notes.concept.uuid, classification.concept.uuid]) };
    const untouched = buildSubmission(input({ existing: done, siblings: [done], loaded, view: viewOf({ [notes.concept.uuid]: "Seen today." }) }));
    expect(untouched.body.observations).not.toHaveProperty("PS Clinician case notes");
    expect(untouched.body.observations).not.toHaveProperty("PS Clinician risk classification");
    const changed = buildSubmission(input({ existing: done, siblings: [done], loaded, view: viewOf({ [notes.concept.uuid]: "Seen again." }) }));
    expect(changed.body.observations["PS Clinician case notes"]).toBe("Seen again.");
  });

  it("sends a hospital only as one of the listed places, never as the name Avni displayed", () => {
    const place = { ...notes, concept: { ...notes.concept, uuid: "loc", name: "PS Institution", dataType: "Location" }, uuid: "loc-el", mandatory: false };
    const withPlace = { ...form, pages: [{ ...form.pages[0], elements: [...form.pages[0].elements, place] }] };
    const answers = { ...view.answers };
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    const shown = buildSubmission(input({ form: withPlace, existing: done, view: viewOf({ ...answers, loc: "Devanahalli MC" }) }));
    expect(shown.body.observations).not.toHaveProperty("PS Institution");
    const picked = buildSubmission(input({ form: withPlace, existing: done, places: new Map([["h1", "Devanahalli MC"]]), view: viewOf({ ...answers, loc: "h1" }) }));
    expect(picked.body.observations["PS Institution"]).toBe("h1");
  });

  it("writes no Encounter ID for a woman with no Patient ID", () => {
    const { body } = buildSubmission(input({ subject: { ID: "woman", observations: {} } as unknown as SubjectApiResponse }));
    expect(body.observations).not.toHaveProperty("Encounter ID");
  });
});

/** Avni holding these visits of hers. A save changes what it holds. */
const avni = (...visits: EncounterApiResponse[]) => {
  const { held, ...saving } = fakeAvni(visits);
  const deps: SubmitDeps = {
    ...saving,
    schedule: vi.fn().mockResolvedValue(undefined),
    settled: vi.fn().mockResolvedValue(undefined),
    adopt: vi.fn(() => ({ loaded: { answers: {}, unmapped: new Set<string>() }, saved: null })),
    onSaved: vi.fn(),
  };
  return { held, deps };
};
/** Avni keeping the clinician's note in words of its own: its answer to the save has them, and so has every later look. */
function inItsOwnWords(d: SubmitDeps) {
  const { create, patch } = d;
  const own = <B extends { observations: Record<string, unknown> }>(body: B): B => ({ ...body, observations: { ...body.observations, [notes.concept.name]: "SEEN TODAY" } });
  d.create = vi.fn((body) => create(own(body)));
  d.patch = vi.fn((uuid, body) => patch(uuid, own(body)));
}
/** The same, which does some things its own way. */
const deps = (over: Partial<SubmitDeps> = {}, ...held: EncounterApiResponse[]): SubmitDeps => ({ ...avni(...held).deps, ...over });

describe("submitClinicianForm", () => {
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
    const d = deps({}, enc({ ID: "theirs", "Encounter date time": "2026-11-22T00:00:00.000Z" }));
    const result = await submitClinicianForm(input(), d);
    expect(result).toEqual({
      ok: false,
      stale: true,
      why: "This form was saved by someone else",
      instead: expect.objectContaining({ ID: "theirs" }),
      message: "This form was saved by someone else after you opened this page, so your answers were not saved. The page now shows what is saved.",
    });
    expect(d.create).not.toHaveBeenCalled();
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("updates an existing visit through the partial update, never the full replace", async () => {
    const done = enc({ ID: "done", "Encounter date time": "2026-11-21T09:00:00.000Z" });
    const d = deps({}, done);
    await submitClinicianForm(input({ existing: done }), d);
    expect(d.patch).toHaveBeenCalledWith("done", expect.objectContaining({ "Encounter type": "Breast Clinician Assessment" }));
    expect(d.create).not.toHaveBeenCalled();
  });

  it("keeps the draft and says why when the save fails, so the clinician can try again", async () => {
    const d = deps({ create: vi.fn().mockRejectedValue(Object.assign(new Error("Network Error"), { isAxiosError: true })) });
    const result = await submitClinicianForm(input(), d);
    expect(result).toMatchObject({ ok: false, retry: true, message: "No connection: the form was not saved. Your changes are kept in this browser; try again." });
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
    const d = deps({}, enc({ ID: "booked-since", "Earliest scheduled date": "2026-11-23T00:00:00.000Z" }));
    const result = await submitClinicianForm(input(), d);
    expect(result.ok).toBe(true);
    expect(d.create).not.toHaveBeenCalled();
    expect(d.patch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(d.patch).mock.calls[0][0]).toBe("booked-since");
  });

  it("books no second Clinician Assessment when one was booked or saved after the page was opened", async () => {
    for (const over of [{ "Earliest scheduled date": "2026-11-23T00:00:00.000Z" }, { "Encounter date time": "2026-11-23T07:00:00.000Z" }]) {
      const d = deps({}, enc({ ID: "since", ...over }));
      expect(await submitClinicianForm(input({ formKey: "assessment" }), d)).toEqual({ ok: true, warning: null });
      expect(d.schedule).not.toHaveBeenCalled();
    }
  });

  it("still counts the form as saved when only the booking fails, and says so", async () => {
    const d = deps({ schedule: vi.fn().mockRejectedValue(new Error("outside catchment")) });
    const result = await submitClinicianForm(input({ formKey: "assessment" }), d);
    expect(result).toEqual({
      ok: true,
      warning: "Saved. The clinician visit could not be booked (outside catchment). The review can still be filled in here.",
    });
    expect(d.onSaved).toHaveBeenCalled();
  });

  it("says in words why the booking failed, not in Avni's own", async () => {
    const saying = async (err: unknown) => {
      const result = await submitClinicianForm(input({ formKey: "assessment" }), deps({ schedule: vi.fn().mockRejectedValue(err) }));
      return result.ok && result.warning;
    };
    expect(await saying(new Error("notInThisUsersCatchment"))).toContain("(she lives outside your area in Avni)");
    expect(await saying(new SignInEnded("NO_ID_TOKEN"))).toContain("(your sign-in has ended)");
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

  it("submits a form that was a draft, and marks a visit booked for it as one", () => {
    expect(status({ mode: "submit", existing: saved({ "PS Clinician form status": "Draft" }) })).toBe("Submitted");
    expect(status({ mode: "draft", existing: enc({ ID: "booked" }) })).toBe("Draft");
  });

  // Submitted by a colleague in the same moment, the form stays submitted, with the outcome of what they entered.
  it("says at a draft only what it changes, of what the app itself writes too", () => {
    const draft = saved({ "PS Clinician form status": ["Draft"], "Encounter ID": "P4001BCL001", "PS Clinician case notes": "Old" });
    const { body } = buildSubmission(input({ mode: "draft", existing: draft, loaded: { answers: { ...view.answers, [notes.concept.uuid]: "Old" }, unmapped: new Set() } }));
    expect(body.observations).toEqual({ "PS Clinician case notes": "Seen today." });
  });

  // 23 Dec 2026: another hospital picked on a draft never went, and the page said "Draft saved". Avni gives a hospital
  // back as a record of its name, which passed for the one just picked.
  it("sends a hospital picked in place of the saved one, and does not name one that was left alone", () => {
    const said = (picked: string) => buildSubmission(input(hospitalPick(picked))).body.observations;
    expect(said("kmch")).toEqual({ "PS Institution": "kmch" });
    expect(said("JSS Hospital")).toEqual({});
    expect(said("jss")).toEqual({}); // a page that picked it goes on holding its id
  });

  it("does not name a record that was left alone, which Avni gave back with its fields in another order", () => {
    const risk = parseForm(riskJson);
    const field = (name: string) => allElements(risk).find((e) => e.concept.name === name)!.concept;
    const [alive, age] = [field("PS Relative alive"), field("PS Relative age at death years")];
    const no = alive.answers.find((a) => a.name === "No")!.uuid;
    const relatives = (record: Record<string, string | number>) => viewOf({ [field("PS Relatives vital status").uuid]: [record] });
    const read = relatives({ [age.uuid]: 61, [alive.uuid]: no });
    const said = (record: Record<string, string | number>) => buildSubmission(input({ ...hospitalPick("jss"), loaded: { answers: read.answers, unmapped: new Set() }, saved: read, view: relatives(record) })).body.observations;
    expect(said({ [alive.uuid]: no, [age.uuid]: 61 })).toEqual({});
    expect(said({ [alive.uuid]: no, [age.uuid]: 62 })).toEqual({ "PS Relatives vital status": [{ "PS Relative alive": "No", "PS Relative age at death years": 62 }] });
  });

  it("clears at a submit only what Avni has: an answer a colleague gives in the same moment stays", () => {
    const [, , diagnosis] = allElements(form).map((e) => e.concept.name);
    const cleared = (observations: Record<string, unknown>) => buildSubmission(input({ existing: saved({ "PS Clinician form status": "Draft", ...observations }) })).body.observations;
    expect(cleared({ [diagnosis]: "Benign" })).toHaveProperty(diagnosis, null);
    expect(cleared({})).not.toHaveProperty(diagnosis);
  });

  it("never turns a submitted form back into a draft", () => {
    expect(status({ mode: "draft", existing: saved({ "PS Clinician form status": "Submitted" }) })).not.toBe("Draft");
    // Submitted before the app recorded a status at all.
    expect(status({ mode: "draft", existing: saved({}) })).toBe("Submitted");
  });

  it("books the Clinician Assessment when the additional assessment is submitted, not at a draft", async () => {
    const atDraft = deps();
    await submitClinicianForm(input({ formKey: "assessment", mode: "draft" }), atDraft);
    expect(atDraft.schedule).not.toHaveBeenCalled();
    const draft = enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": "Draft" } });
    const fromDraft = deps({}, draft);
    await submitClinicianForm(input({ formKey: "assessment", mode: "submit", existing: draft }), fromDraft);
    expect(fromDraft.schedule).toHaveBeenCalledTimes(1);
    const done = { ...draft, observations: { "PS Assessment form status": "Submitted" } };
    const again = deps({}, done);
    await submitClinicianForm(input({ formKey: "assessment", mode: "submit", existing: done, openClinicianVisit: true }), again);
    expect(again.schedule).not.toHaveBeenCalled();
  });

  // SF015: it was tried once, at the first submit, and never again.
  it("books it at a later update when the case has none", async () => {
    const done = enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": "Submitted" } });
    const d = deps({}, done);
    expect(await submitClinicianForm(input({ formKey: "assessment", mode: "submit", existing: done }), d)).toEqual({ ok: true, warning: null });
    expect(d.schedule).toHaveBeenCalledTimes(1);
  });

  it("refuses an update when a colleague changed the form after the page was opened", async () => {
    const opened = { ...saved({}), audit: { "Last modified at": "2026-11-22T00:00:00.000Z" } };
    const since = { ...saved({ "PS Clinician case notes": "Theirs." }), audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "radiology.desk" } };
    const d = deps({}, since);
    expect(await submitClinicianForm(input({ existing: opened }), d)).toEqual({
      ok: false,
      stale: true,
      why: "This form was saved by radiology.desk",
      instead: since,
      message: "This form was saved by radiology.desk after you opened this page, so your answers were not saved. The page now shows what is saved.",
    });
    expect(d.patch).not.toHaveBeenCalled();
  });

  it("refuses an update to a form that was deleted after the page was opened", async () => {
    const d = deps();
    expect(await submitClinicianForm(input({ existing: saved({}) }), d)).toEqual({
      ok: false,
      stale: true,
      why: "This form was discarded or deleted",
      instead: null,
      message: "This form was discarded or deleted after you opened this page, so your answers were not saved. The page now shows what is saved.",
    });
    expect(d.patch).not.toHaveBeenCalled();
    expect(d.create).not.toHaveBeenCalled();
  });

  // 23 Dec 2026: the page said "saved" and the form read "Not started" after it.
  it("does not count as saved when the form was discarded or deleted while the submit was on its way", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Clinician form status": "Draft" } });
    const ways = [{ "External ID": "discarded-f" }, { Voided: true }].flatMap((gone) => [false, true].map((cutOff) => ({ gone, cutOff })));
    for (const { gone, cutOff } of ways) {
      const { held, deps: d } = avni(before);
      if (cutOff) d.settled = vi.fn(async () => void vi.mocked(d.visitsNow).mockRejectedValue(lost())); // its answer says it all the same
      const patch = d.patch;
      d.patch = vi.fn((uuid, body) => {
        held[0] = { ...held[0], ...gone };
        return patch(uuid, body);
      });
      expect(await submitClinicianForm(input({ existing: before, mode: "submit" }), d)).toMatchObject({ ok: false, stale: true, why: "This form was discarded or deleted", instead: null });
      expect(d.onSaved).not.toHaveBeenCalled();
    }
  });

  // What is left on it would count as her form again, with only the answers this save named (breastList.ts, isEmptied).
  it("takes its answers off a form again that was discarded while the save was on its way", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft", "PS Final diagnosis": "Benign" } });
    for (const [mode, fails] of [["submit", false], ["draft", false], ["submit", true]] as const) {
      const { held, deps: d } = avni(before);
      const patch = d.patch;
      d.patch = vi
        .fn()
        .mockImplementationOnce((uuid, body) => {
          held[0] = { ...held[0], "External ID": "discarded-f", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft" } };
          return patch(uuid, body);
        })
        .mockImplementation((uuid, body) => (fails ? Promise.reject(lost()) : patch(uuid, body)));
      expect(await submitClinicianForm(input({ existing: before, mode }), d)).toMatchObject({ ok: false, stale: true, why: "This form was discarded or deleted", instead: null });
      expect(d.patch).toHaveBeenCalledTimes(2);
      if (!fails) expect(held[0]).toMatchObject({ "External ID": "discarded-f", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft" } });
      expect(Object.keys(held[0].observations ?? {}).includes(notes.concept.name)).toBe(fails);
    }
  });

  // 23 Dec 2026: the page said that nothing was saved, and what this save had said stood as her form.
  it("takes them off as well when the answer to that save was lost", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft", "PS Final diagnosis": "Benign" } });
    for (const mode of ["submit", "draft"] as const) {
      const { held, deps: d } = avni(before);
      const emptied = { ...before, "External ID": "discarded-f", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft" } };
      const patch = d.patch;
      d.patch = vi
        .fn(patch)
        .mockImplementationOnce(async (uuid, body) => {
          held[0] = emptied;
          await patch(uuid, body);
          throw lost();
        });
      expect(await submitClinicianForm(input({ existing: before, mode }), d)).toMatchObject({ ok: false, stale: true, why: "This form was discarded or deleted", instead: null });
      expect(held[0]).toMatchObject({ "External ID": "discarded-f", observations: emptied.observations });
      expect(Object.keys(held[0].observations ?? {})).toHaveLength(2);
    }
  });

  // 23 Dec 2026: a save that was held up on its way took a diagnosis off that somebody had submitted on the form since.
  it("takes nothing off a discarded form that somebody has filled in since", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft", "PS Final diagnosis": "Benign" } });
    const theirs = { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Submitted", "PS Final diagnosis": "Malignant" };
    for (const cutOff of [false, true]) {
      const { held, deps: d } = avni(before);
      const patch = d.patch;
      d.patch = vi.fn(async (uuid, body) => {
        held[0] = { ...held[0], "External ID": "discarded-f", observations: theirs };
        const reply = await patch(uuid, body);
        if (cutOff) throw lost();
        return reply;
      });
      expect(await submitClinicianForm(input({ existing: before, mode: "draft" }), d)).toMatchObject({ ok: false, stale: true, instead: { ID: "f" } });
      expect(d.patch).toHaveBeenCalledTimes(1);
      expect(held[0].observations).toMatchObject({ ...theirs, [notes.concept.name]: "Seen today." });
    }
  });

  // 23 Dec 2026: Avni's answer to a save was long on its way, and a diagnosis that somebody had submitted by then was taken off.
  it("goes by what is on a discarded form now, not by an answer that comes late", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft", "PS Final diagnosis": "Benign" } });
    const emptied = { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft" };
    const theirs = { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Submitted", "PS Final diagnosis": "Malignant" };
    for (const mode of ["submit", "draft"] as const) {
      for (const cutOff of [false, true]) {
        const { held, deps: d } = avni(before);
        const patch = d.patch;
        d.patch = vi.fn(async (uuid, body) => {
          held[0] = { ...held[0], "External ID": "discarded-f", observations: emptied };
          const reply = await patch(uuid, body);
          if (cutOff) vi.mocked(d.visitsNow).mockRejectedValue(lost());
          else held[0] = { ...held[0], observations: theirs, audit: { "Last modified at": "2026-11-23T08:00:00.000Z", "Last modified by": "bcs.phone" } };
          return reply;
        });
        const result = await submitClinicianForm(input({ existing: before, mode }), d);
        expect(result).toMatchObject({ ok: false, stale: true, why: cutOff ? "This form was discarded or deleted" : "This form was saved by bcs.phone", instead: cutOff ? null : { ID: "f" } });
        expect(d.patch).toHaveBeenCalledTimes(1);
        if (!cutOff) expect(held[0].observations).toEqual(theirs);
      }
    }
  });

  // 24 Dec 2026: the form was looked at twice, the second time without an answer, and a submit that had not got in read as saved.
  it("goes by the first look at a discarded form when the second one gets no answer", async () => {
    const before = enc({ ID: "f", "External ID": "breast-clinician-scr-1", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft", "PS Final diagnosis": "Benign" } });
    const theirs = { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Submitted", "PS Final diagnosis": "Malignant" };
    const { held, deps: d } = avni(before);
    const patch = d.patch;
    d.patch = vi.fn(async (uuid, body) => {
      held[0] = { ...held[0], "External ID": "discarded-f", observations: { "Encounter ID": "P4001BCL001", "PS Clinician form status": "Draft" } };
      const reply = await patch(uuid, body);
      held[0] = { ...held[0], observations: theirs, audit: { "Last modified at": "2026-11-23T08:00:00.000Z", "Last modified by": "bcs.phone" } };
      return reply;
    });
    d.settled = vi.fn(async () => void vi.mocked(d.visitsNow).mockRejectedValue(lost()));
    expect(await submitClinicianForm(input({ existing: before, mode: "submit" }), d)).toMatchObject({ ok: false, stale: true, why: "This form was saved by bcs.phone", instead: { ID: "f" } });
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("refuses to save over a booked visit that a colleague saved after the page was opened", async () => {
    const booked = { ...enc({ ID: "booked", "Earliest scheduled date": "2026-11-21T00:00:00.000Z" }), audit: { "Last modified at": "2026-11-21T00:00:00.000Z" } };
    const since = {
      ...booked,
      "Encounter date time": "2026-11-23T07:00:00.000Z",
      observations: { "PS Clinician form status": "Submitted" },
      audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "radiology.desk" },
    };
    const d = deps({}, since);
    const result = await submitClinicianForm(input({ mode: "draft", existing: booked }), d);
    expect(result).toMatchObject({ ok: false, stale: true });
    expect((result as { message: string }).message).toContain("radiology.desk");
    expect(d.patch).not.toHaveBeenCalled();
  });

  it("completes a booked visit nobody has saved yet", async () => {
    const booked = { ...enc({ ID: "booked", "Earliest scheduled date": "2026-11-21T00:00:00.000Z" }), audit: { "Last modified at": "2026-11-21T00:00:00.000Z" } };
    const d = deps({}, booked);
    expect((await submitClinicianForm(input({ existing: booked }), d)).ok).toBe(true);
    expect(vi.mocked(d.patch).mock.calls.map(([uuid]) => uuid)).toEqual(["booked"]);
  });

  it("updates when nobody else has changed the form", async () => {
    const opened = { ...saved({}), audit: { "Last modified at": "2026-11-22T00:00:00.000Z" } };
    const d = deps({}, opened);
    expect((await submitClinicianForm(input({ existing: opened }), d)).ok).toBe(true);
    expect(d.patch).toHaveBeenCalledTimes(1);
  });
});

// 22 Dec 2026: both cases of a woman referred twice took the visit booked for the first, and the review saved second replaced the other.
describe("the visit booked for a woman with two cases", () => {
  const second = referral("scr-2", "2026-12-10T05:00:00.000Z");
  const booked = enc({ ID: "booked", "Earliest scheduled date": "2026-11-23T00:00:00.000Z", audit: { "Last modified at": "2026-11-23T08:00:00.000Z" } });
  const review = (of: EncounterApiResponse, note: string) =>
    input({
      screening: of,
      screenings: [screening, second],
      existing: booked,
      siblings: [booked],
      view: viewOf({ ...view.answers, [notes.concept.uuid]: note }),
      now: new Date("2026-12-22T08:00:00.000Z"),
    });
  const reviews = (held: EncounterApiResponse[]) => held.map((v) => [v["External ID"], v.observations?.["PS Clinician case notes"]]);

  it("is filled by the review saved first, and the other case gets a visit of its own", async () => {
    // Both pages were opened while the visit was still free.
    for (const [first, then] of [[screening, second], [second, screening]]) {
      const { held, deps: d } = avni(booked);
      expect((await submitClinicianForm(review(first, "The first."), d)).ok).toBe(true);
      expect((await submitClinicianForm(review(then, "The other."), d)).ok).toBe(true);
      expect(reviews(held)).toEqual([
        [`breast-clinician-${first.ID}-booked`, "The first."],
        [`breast-clinician-${then.ID}`, "The other."],
      ]);
    }
  });

  it("does not pass a case marked complete on to her other case", async () => {
    const { held, deps: d } = avni(booked);
    await submitClinicianForm(review(screening, "The first."), d);
    held[0] = { ...held[0], observations: { ...held[0].observations, "PS Case status": "Completed" } };
    await submitClinicianForm(review(second, "The other."), d);
    expect(held.map((v) => v.observations?.["PS Case status"])).toEqual(["Completed", undefined]);
  });

  it("is left alone when it was cancelled or deleted after the page was opened", async () => {
    for (const over of [{ "Cancel date time": "2026-12-20T00:00:00.000Z" }, null]) {
      const { held, deps: d } = over ? avni({ ...booked, ...over }) : avni();
      expect((await submitClinicianForm(review(screening, "Seen."), d)).ok).toBe(true);
      expect(d.patch).not.toHaveBeenCalled();
      expect(reviews(held.slice(-1))).toEqual([["breast-clinician-scr-1", "Seen."]]);
    }
  });
});

describe("the imaging form", () => {
  const imagingForm = parseForm(imagingJson);
  const el = (name: string) => allElements(imagingForm).find((e) => e.concept.name === name)!;
  const coded = (name: string, answer: string) => ({ [el(name).concept.uuid]: el(name).concept.answers.find((a) => a.name === answer)!.uuid });
  const file = "https://bucket.s3.ap-south-1.amazonaws.com/org/left.dcm";
  const imaging = (answers: FormView["answers"], over: Partial<SubmitInput> = {}) =>
    buildSubmission(input({ formKey: "imaging", form: imagingForm, view: viewOf(answers), ...over })).body.observations;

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

  it("clears a saved ground truth when no answer says one any more, and does not name one that Avni has not", () => {
    const savedWith = (observations: Record<string, unknown>) =>
      enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-22T00:00:00.000Z", observations });
    const none = coded("PS Biopsy status", "Not advised");
    expect(imaging(none, { existing: savedWith({ "PS Ground truth outcome": "High" }) })).toHaveProperty("PS Ground truth outcome", null);
    expect(imaging(none, { existing: savedWith({}) })).not.toHaveProperty("PS Ground truth outcome"); // a colleague may be giving it one just now
  });

  it("removes a file answer when its last file was removed from a saved form", () => {
    const savedVisit = enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Left CC mammogram DICOM": ["https://b/1.dcm"] } });
    const obs = imaging({ ...coded("PS Imaging performed", "Mammogram") }, { existing: savedVisit });
    expect(obs["PS Left CC mammogram DICOM"]).toBeNull();
    expect(obs["PS Imaging form status"]).toBe("Submitted");
  });
});

// 22 Dec 2026: a biopsy advised after a case was marked complete left it under Completed cases, on no work list.
describe("an update to a case marked complete", () => {
  const imagingForm = parseForm(imagingJson);
  const coded = (of: ReturnType<typeof allElements>, name: string, answer: string) => {
    const e = of.find((x) => x.concept.name === name)!;
    return { [e.concept.uuid]: e.concept.answers.find((a) => a.name === answer)!.uuid };
  };
  const results = { "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Breast density": "B · scattered fibroglandular" };
  const imagingAnswers = (biopsy: Record<string, string>) =>
    Object.entries({ ...results, ...biopsy }).reduce((a, [name, answer]) => ({ ...a, ...coded(allElements(imagingForm), name, answer) }), {});
  const imagingVisit = (biopsy: Record<string, string>) =>
    enc({
      ID: "img",
      "Encounter type": "Breast Imaging and Reports",
      "Encounter date time": "2026-11-21T09:00:00.000Z",
      observations: { ...results, "PS Imaging form status": "Submitted", ...biopsy },
      audit: { "Last modified at": "2026-11-21T09:00:00.000Z" },
    });
  const reviewVisit = (diagnosis: string, caseStatus: string | null = "Completed") =>
    enc({
      ID: "rev",
      "Encounter date time": "2026-11-21T10:00:00.000Z",
      observations: { "PS Clinician form status": "Submitted", "PS Final diagnosis": diagnosis, ...(caseStatus ? { "PS Case status": caseStatus } : {}) },
    });
  const NOT_ADVISED = { "PS Biopsy status": "Not advised" };
  const ADVISED = { "PS Biopsy status": "Advised – not yet done" };
  const RESULT = { "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" };
  /** An update to one of the two forms, and both as they are in Avni. */
  interface Update {
    of: SubmitInput;
    held: EncounterApiResponse[];
  }
  const save = async ({ of, held }: Update, change: (d: SubmitDeps) => void = () => {}) => {
    const { deps: d } = avni(...held);
    change(d);
    return { d, result: await submitClinicianForm(of, d) };
  };
  /** Imaging & reports updated from one biopsy answer to another. */
  const imagingUpdate = (from: Record<string, string>, to: Record<string, string>, review: EncounterApiResponse): Update => ({
    of: input({
      formKey: "imaging",
      form: imagingForm,
      view: viewOf(imagingAnswers(to)),
      existing: imagingVisit(from),
      imagingVisit: imagingVisit(from),
    }),
    held: [imagingVisit(from), review],
  });
  const patched = (d: SubmitDeps) => vi.mocked(d.patch).mock.calls.map(([uuid, body]) => [uuid, body.observations["PS Case status"]]);

  it("opens the case first, then saves the biopsy that is now advised", async () => {
    const { d, result } = await save(imagingUpdate(NOT_ADVISED, ADVISED, reviewVisit("Benign")));
    expect(result).toEqual({ ok: true, warning: null });
    expect(patched(d)).toEqual([["rev", "Open"], ["img", undefined]]);
    expect(vi.mocked(d.patch).mock.calls[0][1]).toEqual({ "Encounter type": "Breast Clinician Assessment", observations: { "PS Case status": "Open" } });
  });

  // Otherwise a case read as open only for its pending biopsy would close itself as the result is typed.
  it("opens it as well when the update records the result a pending biopsy was waiting for", async () => {
    expect(patched((await save(imagingUpdate(ADVISED, RESULT, reviewVisit("Benign")))).d)).toEqual([["rev", "Open"], ["img", undefined]]);
    expect(patched((await save(imagingUpdate(NOT_ADVISED, RESULT, reviewVisit("Suspicious – biopsy advised")))).d)).toEqual([["rev", "Open"], ["img", undefined]]);
  });

  // 22 Dec 2026: a malignant result typed straight into a completed case stayed under Completed cases, beside "Benign".
  it("opens it when a result nobody was waiting for comes in, or a result is corrected", async () => {
    const malignant = { ...RESULT, "PS Biopsy result": "Malignant" };
    for (const [from, to] of [
      [NOT_ADVISED, malignant],
      [RESULT, malignant],
      [RESULT, NOT_ADVISED],
      [NOT_ADVISED, { ...NOT_ADVISED, "PS Mammogram BI-RADS": "BI-RADS 5" }],
    ]) {
      const { d } = await save(imagingUpdate(from, to, reviewVisit("Benign")));
      expect([from, to, patched(d)]).toEqual([from, to, [["rev", "Open"], ["img", undefined]]]);
    }
  });

  it("opens it when a draft that came up on it is submitted as it stands", async () => {
    const { of, held } = imagingUpdate(NOT_ADVISED, NOT_ADVISED, reviewVisit("Benign"));
    const draft = { ...held[0], observations: { ...held[0].observations, "PS Imaging form status": "Draft" } };
    expect(patched((await save({ of: { ...of, existing: draft, imagingVisit: draft }, held: [draft, held[1]] })).d)).toEqual([["rev", "Open"], ["img", undefined]]);
  });

  it("leaves the case complete when no answer changed that the review rests on, such as when a report is added", async () => {
    const file = { [allElements(imagingForm).find((e) => e.concept.name === "PS Biopsy report")!.concept.uuid]: ["https://bucket/report.pdf"] };
    const updates: Array<[Record<string, string>, FormView["answers"]]> = [[NOT_ADVISED, {}], [RESULT, file]];
    for (const [answers, more] of updates) {
      const { of, held } = imagingUpdate(answers, answers, reviewVisit("Benign"));
      const { d } = await save({ of: { ...of, view: { ...of.view, answers: { ...of.view.answers, ...more } } }, held });
      expect(patched(d)).toEqual([["img", undefined]]);
    }
  });

  it("writes nothing extra on a case that is open", async () => {
    for (const status of [null, "Open"]) {
      const { d } = await save(imagingUpdate(NOT_ADVISED, ADVISED, reviewVisit("Benign", status)));
      expect(patched(d)).toEqual([["img", undefined]]);
    }
  });

  it("opens it in the same save when the clinician review itself changes the diagnosis", async () => {
    const reviewUpdate = (from: string, to: string, biopsy: Record<string, string>): Update => {
      const [saved, imaging] = [reviewVisit(from), imagingVisit(biopsy)];
      const answers = { ...view.answers, ...coded(allElements(form), finalDiagnosis.concept.name, to) };
      return { of: input({ view: viewOf(answers), existing: saved, imagingVisit: imaging }), held: [saved, imaging] };
    };
    for (const [from, to, biopsy, status] of [
      ["Benign", "Suspicious – biopsy advised", NOT_ADVISED, "Open"],
      ["Benign", "Incomplete – recall advised", NOT_ADVISED, "Open"],
      ["Incomplete – recall advised", "Benign", NOT_ADVISED, "Open"],
      ["Benign", "Probably benign", NOT_ADVISED, undefined],
      // Another biopsy advised after the first one's result: nothing would be awaited on the forms, and the case would stay closed.
      ["Benign", "Suspicious – biopsy advised", RESULT, "Open"],
      ["Suspicious – biopsy advised", "Suspicious – biopsy advised", RESULT, undefined],
    ] as const) {
      const { d } = await save(reviewUpdate(from, to, biopsy));
      expect([from, to, patched(d)]).toEqual([from, to, [["rev", status]]]);
    }
  });

  it("saves nothing when the case could not be opened, so the two never disagree", async () => {
    const { d, result } = await save(imagingUpdate(ADVISED, RESULT, reviewVisit("Benign")), (d) => vi.mocked(d.patch).mockRejectedValueOnce(answered(502)));
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^The form was not saved/) });
    expect(d.patch).toHaveBeenCalledTimes(1);
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("says the form was not saved when only the second save fails: the case is left open, never closed", async () => {
    const { d, result } = await save(imagingUpdate(ADVISED, RESULT, reviewVisit("Benign")), ({ patch }) =>
      vi.mocked(patch).mockImplementationOnce(vi.mocked(patch).getMockImplementation()!).mockRejectedValueOnce(answered(502)),
    );
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^The form was not saved/) });
    expect(patched(d)).toEqual([["rev", "Open"], ["img", undefined]]);
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("saves nothing more when somebody saved the form while the case was being opened", async () => {
    let opened = false;
    const { d, result } = await save(imagingUpdate(NOT_ADVISED, ADVISED, reviewVisit("Benign")), (d) => {
      const { patch, visitsNow } = d;
      const theirs = { audit: { "Last modified at": "2026-11-23T07:59:00.000Z", "Last modified by": "dr.two" } };
      d.patch = vi.fn((uuid, body) => ((opened ||= uuid === "rev"), patch(uuid, body)));
      d.visitsNow = vi.fn(async (of) => (await visitsNow(of)).map((v) => (opened && v.ID === "img" ? { ...v, ...theirs } : v)));
    });
    expect(result).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
    expect(patched(d)).toEqual([["rev", "Open"]]);
  });

  it("still saves the form for an account that may not edit the review, and says who has to look", async () => {
    const noRight = (d: SubmitDeps) => vi.mocked(d.patch).mockRejectedValueOnce(answered(403));
    const settling = await save(imagingUpdate(ADVISED, RESULT, reviewVisit("Benign")), noRight);
    expect(settling.result).toEqual({
      ok: true,
      warning: "Saved. This case was marked complete, and your account is not allowed to open it again. Ask the clinician to check the final diagnosis against these results.",
    });
    expect(settling.d.onSaved).toHaveBeenCalledTimes(1);
    // Turned away for being too busy, the account may well be allowed to: nothing is saved, so that the case does not stay closed over the result.
    const busy = await save(imagingUpdate(ADVISED, RESULT, reviewVisit("Benign")), (d) => vi.mocked(d.patch).mockRejectedValueOnce(turnedAway()));
    expect(busy.result).toMatchObject({ ok: false, retry: true });
    expect(busy.d.patch).toHaveBeenCalledTimes(1);
    // A pending biopsy opens the case by itself, on the list and here.
    expect((await save(imagingUpdate(NOT_ADVISED, ADVISED, reviewVisit("Benign")), noRight)).result).toEqual({ ok: true, warning: null });
  });

  it("hands back the review as it now stands, so the page reads the case as open even when the form's own save then fails", async () => {
    const onReopened = vi.fn();
    await save(imagingUpdate(NOT_ADVISED, ADVISED, reviewVisit("Benign")), (d) => void (d.onReopened = onReopened));
    expect(onReopened).toHaveBeenCalledWith(expect.objectContaining({ ID: "rev" }));
  });
});

// 22 Dec 2026: the app writes the case's status on the review, and that write made a review being typed count as out of date.
describe("a review on which only the case's status was written since the page was opened", () => {
  const opened = enc({
    ID: "rev",
    "Encounter date time": "2026-11-21T10:00:00.000Z",
    observations: { "PS Clinician form status": "Submitted", "PS Final diagnosis": "Benign", "PS Clinician case notes": "As opened.", "PS Case status": "Completed" },
    audit: { "Last modified at": "2026-11-21T10:00:00.000Z" },
  });
  const since = (over: Record<string, unknown>) => ({
    ...opened,
    observations: { ...opened.observations, "PS Case status": "Open", ...over },
    audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "radiology.desk" },
  });

  it("is saved with what was typed", async () => {
    const d = deps({}, since({}));
    expect(await submitClinicianForm(input({ existing: opened }), d)).toEqual({ ok: true, warning: null });
    expect(vi.mocked(d.patch).mock.calls[0][1].observations["PS Clinician case notes"]).toBe("Seen today.");
  });

  it("names the imaging results that opened the case again, and leaves the review as it is typed", async () => {
    const imaging = (biopsy: string) =>
      enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-21T09:00:00.000Z", observations: { "PS Biopsy status": biopsy } });
    const now = imaging("Advised – not yet done");
    const result = await submitClinicianForm(input({ existing: opened, imagingVisit: imaging("Not advised") }), deps({}, since({}), now));
    expect(result).toMatchObject({ ok: false, imagingNow: now, message: expect.stringContaining("Biopsy status is now Advised – not yet done") });
    expect(result).not.toHaveProperty("stale");
  });

  it("is still refused once a person has changed it", async () => {
    const d = deps({}, since({ "PS Clinician case notes": "Changed by a colleague." }));
    expect(await submitClinicianForm(input({ existing: opened }), d)).toMatchObject({ ok: false, stale: true });
    expect(d.patch).not.toHaveBeenCalled();
  });
});

// 22 Dec 2026: results, files and answers went from Avni without anybody having said so.
describe("answers a save would take off the case", () => {
  const imagingForm = parseForm(imagingJson);
  const by = (name: string) => allElements(imagingForm).find((e) => e.concept.name === name)!;
  const coded = (name: string, answer: string) => ({ [by(name).concept.uuid]: by(name).concept.answers.find((a) => a.name === answer)!.uuid });
  const nobody = { uuid: "woman", gender: "Female", dateOfBirth: "1980-01-01", earlier: [] };
  const at = { uuid: "img", encounterType: "Breast Imaging and Reports", encounterDateTime: new Date("2026-11-22T00:00:00.000Z") };
  const read = (answers: FormView["answers"]) => evaluate(imagingForm, answers, nobody, at);
  const left = by("PS Left CC mammogram DICOM").concept.uuid;
  const mammogram = { ...coded("PS Imaging performed", "Mammogram"), ...coded("PS Mammogram BI-RADS", "BI-RADS 4"), ...coded("PS Breast density", "B · scattered fibroglandular"), [left]: ["https://b/1.dcm"] };
  const status = coded("PS Biopsy status", "Not advised");
  const existing = (formStatus: "Draft" | "Submitted") =>
    enc({
      ID: "img",
      "Encounter type": "Breast Imaging and Reports",
      "Encounter date time": "2026-11-22T00:00:00.000Z",
      observations: {
        "PS Imaging form status": formStatus,
        "Encounter ID": "P4001BIR001",
        "PS Imaging performed": "Mammogram",
        "PS Mammogram BI-RADS": "BI-RADS 4",
        "PS Breast density": "B · scattered fibroglandular",
        "PS Left CC mammogram DICOM": ["https://b/1.dcm"],
        "PS Biopsy status": "Not advised",
        "PS Ground truth outcome": "High",
      },
    });
  /** The mammogram's results saved, then "Ultrasound" tapped and its BI-RADS given. */
  const changed = (formStatus: "Draft" | "Submitted", over: Partial<SubmitInput> = {}) => {
    const saved = read({ ...mammogram, ...status });
    const view = read({ ...saved.kept, ...coded("PS Imaging performed", "Ultrasound"), ...coded("PS Ultrasound BI-RADS", "BI-RADS 2") });
    const loaded = { answers: saved.kept, unmapped: new Set<string>() };
    return input({ formKey: "imaging", form: imagingForm, view, saved, loaded, existing: existing(formStatus), ...over });
  };

  it("are asked about first, before anything is read or sent", async () => {
    const d = deps();
    const result = await submitClinicianForm(changed("Submitted"), d);
    expect(result).toEqual({
      ok: false,
      message: "",
      leaving: {
        kind: "results",
        answers: [
          { label: by("PS Mammogram BI-RADS").name, text: "BI-RADS 4" },
          { label: by("PS Breast density").name, text: "B · scattered fibroglandular" },
          { label: by("PS Left CC mammogram DICOM").name, text: "1 file" },
        ],
      },
    });
    for (const call of [d.patch, d.visitsNow, d.onSaved]) expect(call).not.toHaveBeenCalled();
  });

  it("are removed once the clinician says so", async () => {
    const d = deps({}, existing("Submitted"));
    expect(await submitClinicianForm(changed("Submitted", { leaving: "remove" }), d)).toEqual({ ok: true, warning: null });
    expect(vi.mocked(d.patch).mock.calls[0][1].observations).toMatchObject({
      "PS Imaging performed": "Ultrasound",
      "PS Mammogram BI-RADS": null,
      "PS Breast density": null,
      "PS Left CC mammogram DICOM": null,
      "PS Ground truth outcome": "Low",
    });
  });

  it("stay in Avni at an automatic save, which nobody pressed a button for", async () => {
    const { deps: d } = avni(existing("Draft"));
    expect((await submitClinicianForm(changed("Draft", { mode: "draft" }), d)).ok).toBe(true);
    expect(vi.mocked(d.patch).mock.calls[0][1].observations).toEqual({
      "PS Imaging performed": "Ultrasound",
      "PS Ultrasound BI-RADS": "BI-RADS 2",
      "PS Ground truth outcome": "Low",
    });
  });

  it("go at an automatic save when the clinician cleared them on the form", () => {
    const saved = read({ ...mammogram, ...status });
    const view = read({ ...saved.kept, [left]: undefined });
    const draft = input({ mode: "draft", formKey: "imaging", form: imagingForm, view, saved, loaded: { answers: saved.kept, unmapped: new Set() }, existing: existing("Draft") });
    expect(buildSubmission(draft).body.observations).toEqual({ "PS Left CC mammogram DICOM": null });
  });

  // 23 Dec 2026: cleared in the same go, such an answer stayed in Avni while the page said the draft was saved.
  it("go as well when the draft had hidden them and she cleared one after showing them again; the others are not named", () => {
    const saved = read({ ...mammogram, ...status, ...coded("PS Imaging performed", "Ultrasound") });
    const view = read({ ...saved.kept, ...coded("PS Imaging performed", "Mammogram"), [by("PS Mammogram BI-RADS").concept.uuid]: undefined });
    const hadUltrasound = existing("Draft");
    hadUltrasound.observations = { ...hadUltrasound.observations, "PS Imaging performed": "Ultrasound" };
    const draft = input({ mode: "draft", formKey: "imaging", form: imagingForm, view, saved, loaded: { answers: saved.kept, unmapped: new Set() }, existing: hadUltrasound });
    expect(buildSubmission(draft).body.observations).toEqual({
      "PS Imaging performed": "Mammogram",
      "PS Mammogram BI-RADS": null,
      "PS Ground truth outcome": null,
    });
  });

  describe("because the screening was corrected", () => {
    const [riskForm, screeningForm] = [riskJson, screeningJson].map((json) => parseForm(json));
    const named = (of: FormDef, name: string) => allElements(of).find((e) => e.concept.name === name)!;
    const pick = (of: FormDef, name: string, answer: string) => ({ [named(of, name).concept.uuid]: named(of, name).concept.answers.find((a) => a.name === answer)!.uuid });
    const woman = {
      ...nobody,
      earlier: [
        {
          uuid: "scr-1",
          encounterType: "Breast Cancer Screening",
          encounterDateTime: "2026-11-20T05:00:00.000Z",
          cancelDateTime: null,
          answers: pick(screeningForm, "PS PCOS diagnosed", "No"),
          concepts: allElements(screeningForm).map((e) => e.concept),
        },
      ],
    };
    const PCOS = "PS Age at PCOS diagnosis years";
    const readRisk = (answers: FormView["answers"]) =>
      evaluate(riskForm, answers, woman, { uuid: "a", encounterType: "Breast Cancer Risk Assessment", encounterDateTime: new Date("2026-11-22T00:00:00.000Z") });
    const inAvni = {
      [named(riskForm, "PS Age at PCOS diagnosis years").concept.uuid]: 24,
      ...pick(riskForm, "PS Thyroid disease", "Yes"),
      ...pick(riskForm, "PS Thyroid medication", "Yes"),
    };
    const assessment = (over: Partial<SubmitInput>) => {
      const saved = readRisk(inAvni);
      return input({
        formKey: "assessment",
        form: riskForm,
        saved,
        loaded: { answers: inAvni, unmapped: new Set() },
        view: readRisk({ ...saved.kept, ...pick(riskForm, "PS Thyroid disease", "No") }),
        existing: enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": over.mode === "draft" ? "Draft" : "Submitted", [PCOS]: 24, "PS Thyroid disease": "Yes", "PS Thyroid medication": "Yes" } }),
        ...over,
      });
    };

    it("are asked about, and kept or removed as the clinician says", async () => {
      expect(await submitClinicianForm(assessment({}), deps())).toMatchObject({ ok: false, leaving: { kind: "closed", answers: [{ label: named(riskForm, PCOS).name }] } });
      expect(buildSubmission(assessment({ leaving: "remove" })).body.observations[PCOS]).toBeNull();
      const kept = buildSubmission(assessment({ leaving: "keep" })).body.observations;
      expect(kept).not.toHaveProperty(PCOS);
      expect(kept["PS Thyroid medication"]).toBeNull();
    });

    it("are left alone at an automatic save, which still clears what the clinician's own change closed", () => {
      const sent = buildSubmission(assessment({ mode: "draft" })).body.observations;
      expect(sent).not.toHaveProperty(PCOS);
      expect(sent).toMatchObject({ "PS Thyroid disease": "No", "PS Thyroid medication": null });
    });
  });
});

// 22 Dec 2026: a review could be submitted on imaging results a colleague had corrected after the page was opened.
describe("a clinician review, and the imaging results it was made on", () => {
  const results = (over: Record<string, unknown> = {}, by = "radiology.desk", at = "2026-11-23T07:00:00.000Z") =>
    enc({
      ID: "img",
      "Encounter type": "Breast Imaging and Reports",
      "Encounter date time": "2026-11-21T09:00:00.000Z",
      observations: { "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Breast density": "B · scattered fibroglandular", ...over },
      audit: { "Last modified at": at, "Last modified by": by },
    });
  const submitWith = async (now: EncounterApiResponse | null, over: Partial<SubmitInput> = {}) => {
    const { deps: d } = avni(...[now, over.existing].filter((v) => !!v));
    return { d, result: await submitClinicianForm(input({ imagingVisit: results(), ...over }), d) };
  };

  it("is not saved when they have changed: what changed is named, and the new results are handed back", async () => {
    const now = results({ "PS Mammogram BI-RADS": "BI-RADS 4", "PS Biopsy status": "Advised – not yet done" });
    const { d, result } = await submitWith(now);
    expect(result).toEqual({
      ok: false,
      imagingNow: now,
      message:
        "Imaging & reports was changed by radiology.desk after you opened this page: Mammogram BI-RADS is now BI-RADS 4 (was BI-RADS 2); Biopsy status is now Advised – not yet done. Your review was not saved. Check it against these results, then submit it again.",
    });
    expect(d.create).not.toHaveBeenCalled();
    expect(d.patch).not.toHaveBeenCalled();
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  it("is not saved when the results are gone", async () => {
    const { result } = await submitWith(null);
    expect(result).toMatchObject({ ok: false, imagingNow: null, message: expect.stringContaining("Mammogram BI-RADS is no longer recorded (was BI-RADS 2)") });
  });

  it("is saved when only something else about that form changed, such as a file or the time it was saved", async () => {
    const { result } = await submitWith(results({ "PS Left CC mammogram DICOM": ["https://bucket/left.dcm"] }, "someone.else", "2026-11-23T07:59:00.000Z"));
    expect(result).toEqual({ ok: true, warning: null });
  });

  // 23 Dec 2026: a deleted screening had left two imaging drafts, and the review was refused over the one nobody had open.
  it("goes by the imaging draft the page shows when the case has two", async () => {
    const draft = (ID: string, over: Record<string, unknown>) => ({ ...results({ "PS Imaging form status": "Draft", ...over }), ID });
    const [shown, other] = [draft("shown", { "PS Imaging performed": "Not performed" }), draft("other", { "PS Mammogram BI-RADS": "BI-RADS 4" })];
    const { deps: d } = avni(shown, other);
    expect(await submitClinicianForm(input({ imagingVisit: shown }), d)).toEqual({ ok: true, warning: null });
  });

  it("is not saved when the results could not be read again", async () => {
    const d = deps({ visitsNow: vi.fn((of) => (of === "imaging" ? Promise.reject(lost()) : Promise.resolve([]))) });
    const result = await submitClinicianForm(input({ imagingVisit: results() }), d);
    expect(result).toMatchObject({ ok: false, message: expect.stringMatching(/^No connection: the form was not saved/) });
    expect(d.create).not.toHaveBeenCalled();
  });

  it("is checked at an update as well, and not at a draft or for another form", async () => {
    const done = enc({ ID: "rev", "Encounter date time": "2026-11-21T10:00:00.000Z" });
    const changed = results({ "PS Mammogram BI-RADS": "BI-RADS 4" });
    expect((await submitWith(changed, { existing: done })).result.ok).toBe(false);
    for (const over of [{ mode: "draft" }, { formKey: "assessment" }] as const) {
      const { d, result } = await submitWith(changed, over);
      expect(result.ok).toBe(true);
      expect(d.visitsNow).not.toHaveBeenCalledWith("imaging");
    }
  });
});

const NOT_SAVED = "No connection: the form was not saved. Your changes are kept in this browser; try again.";

// 22 Dec 2026: after a lost reply the page took its own save for somebody else's, and dropped what was typed next.
describe("a save that got no clear answer", () => {
  const UNCONFIRMED = {
    ok: false,
    retry: true,
    unsure: true,
    message:
      "We could not confirm the save, because the connection dropped. Your answers are kept in this browser. Try again once you are connected; nothing is saved twice.",
  };
  const opened = enc({
    ID: "f",
    "External ID": "breast-clinician-scr-1",
    "Encounter date time": "2026-11-22T00:00:00.000Z",
    observations: { "PS Clinician form status": "Draft", "PS Clinician case notes": "Old" },
    audit: { "Last modified at": "2026-11-22T00:00:00.000Z", "Last modified by": "dr.one" },
  });
  const more = viewOf({ ...view.answers, [notes.concept.uuid]: "Seen today, and again." });

  /** An Avni that loses its answer to every save: after taking it in, unless told not to. `back`: the same one, answering again. */
  function losing(before: EncounterApiResponse | null, { saves = true, staysDown = false, error = lost() as Error } = {}) {
    const back = avni(...(before ? [before] : []));
    // What was sent, as the page reads it back.
    back.deps.adopt = vi.fn(() => ({ loaded: { answers: view.answers, unmapped: new Set<string>() }, saved: view }));
    let down = false;
    const lose = <A extends unknown[]>(save: (...args: A) => Promise<EncounterApiResponse>) =>
      vi.fn(async (...args: A): Promise<EncounterApiResponse> => {
        if (saves) await save(...args);
        down = staysDown;
        throw error;
      });
    const visitsNow = vi.fn((of: ClinicianFormKey) => (down ? Promise.reject(lost()) : back.deps.visitsNow(of)));
    const [create, patch] = [back.deps.create, back.deps.patch];
    return { held: back.held, back: back.deps, deps: { ...back.deps, create: lose(create), patch: lose(patch), visitsNow } };
  }
  /** A first try whose answer is lost, with no connection after it: what the page knows of it then, and Avni once it can be reached again. */
  async function firstTry(over: Partial<SubmitInput>, { saves = true } = {}) {
    const { held, back, deps: d } = losing(over.existing ?? null, { saves, staysDown: true });
    let sent: SubmitInput["unsure"];
    const result = await submitClinicianForm(input(over), { ...d, onSending: (s) => void (sent = s) });
    for (const save of [back.create, back.patch]) vi.mocked(save).mockClear();
    return { result, sent, held, offline: d, back };
  }

  it("is found in Avni, and counts as saved: the visit that follows is still booked", async () => {
    const { deps: d } = losing(null);
    expect(await submitClinicianForm(input({ formKey: "assessment" }), d)).toEqual({ ok: true, warning: null });
    expect(d.create).toHaveBeenCalledTimes(1);
    expect(d.onSaved).toHaveBeenCalledTimes(1);
    expect(d.schedule).toHaveBeenCalledTimes(1);
  });

  it("is found as well after a fault at Avni's end", async () => {
    expect(await submitClinicianForm(input({ existing: opened }), losing(opened, { error: answered(504) }).deps)).toEqual({ ok: true, warning: null });
  });

  it("is not saved when Avni still has what it had, but may yet arrive", async () => {
    const { deps: d } = losing(opened, { saves: false });
    expect(await submitClinicianForm(input({ existing: opened }), d)).toEqual({ ok: false, retry: true, unsure: true, message: NOT_SAVED });
    expect(d.onSaved).not.toHaveBeenCalled();
  });

  // 23 Dec 2026: any hospital passed for the one that was picked, so a colleague's took its place without a word.
  describe("with a hospital picked in it", () => {
    const from = (name: string, by: string) => (v: EncounterApiResponse) => ({
      ...v,
      observations: { ...v.observations, "PS Institution": { "Mammography Centre": name, District: "Mysuru" } },
      audit: { "Last modified at": "2026-11-23T08:00:01.000Z", "Last modified by": by },
    });
    const picked = hospitalPick("kmch");

    it("is found by the name of that hospital, and not taken for in when the form has another", async () => {
      const after = (kept: ReturnType<typeof from>) => {
        const { held, deps: d } = losing(picked.existing!);
        d.patch = vi.fn(() => {
          held[0] = kept(held[0]);
          return Promise.reject(lost());
        });
        return submitClinicianForm(input(picked), d);
      };
      expect(await after(from("KMCH", "dr.one"))).toMatchObject({ ok: true, draft: { ID: "a" } });
      expect(await after(from("Devanahalli MC", "dr.two"))).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
    });

    it("is known by that name too when the connection is back: found, it is not sent again", async () => {
      const again = async (kept: ReturnType<typeof from>) => {
        const { sent, held, back } = await firstTry(picked);
        held[0] = kept(held[0]);
        const result = await submitClinicianForm(input({ ...picked, unsure: sent }), back);
        expect(back.patch).not.toHaveBeenCalled();
        return result;
      };
      expect(await again(from("KMCH", "dr.one"))).toMatchObject({ ok: true, draft: { ID: "a" } });
      expect(await again(from("Devanahalli MC", "dr.two"))).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
    });
  });

  it("is said to be unconfirmed when the form cannot be read again either, and stays so while it cannot", async () => {
    const { result, sent, offline } = await firstTry({});
    expect(result).toEqual(UNCONFIRMED);
    expect(await submitClinicianForm(input({ unsure: sent }), offline)).toEqual(UNCONFIRMED);
    expect(offline.create).toHaveBeenCalledTimes(1); // the first try's: nothing went this time
  });

  it("is not taken for this page's own when somebody else has saved the form meanwhile", async () => {
    const { held, deps: d } = losing(opened);
    d.patch = vi.fn(() => {
      held[0] = { ...opened, observations: { "PS Clinician case notes": "Hers" }, audit: { "Last modified at": "2026-11-23T08:00:01.000Z", "Last modified by": "dr.two" } };
      return Promise.reject(lost());
    });
    const result = await submitClinicianForm(input({ existing: opened }), d);
    expect(result).toMatchObject({ ok: false, stale: true, message: expect.stringContaining("saved by dr.two") });
    expect(result).not.toHaveProperty("unsure");
  });

  it("tells the page what is about to go, so that a reload in between knows of it", async () => {
    const { deps: d } = avni(opened);
    d.onSending = vi.fn();
    await submitClinicianForm(input({ existing: opened }), d);
    expect(d.onSending).toHaveBeenCalledWith({
      answers: view.kept,
      observations: {
        "Encounter ID": "P4001BCL001",
        "PS Clinician form status": "Submitted",
        "PS Clinician risk classification": classification.concept.answers[0].name,
        "PS Clinician case notes": "Seen today.",
      },
    });
    expect(vi.mocked(d.onSending).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(d.patch).mock.invocationCallOrder[0]);
  });

  it("is found at the next try, and not sent again when nothing was typed since", async () => {
    const { sent, held, back } = await firstTry({ formKey: "assessment" });
    expect(await submitClinicianForm(input({ formKey: "assessment", unsure: sent }), back)).toEqual({ ok: true, warning: null });
    for (const save of [back.create, back.patch]) expect(save).not.toHaveBeenCalled();
    expect(back.adopt).toHaveBeenCalledWith(held[0]);
    expect(back.onSaved).toHaveBeenCalledTimes(1);
    expect(back.schedule).toHaveBeenCalledTimes(1);
  });

  it("is built on at the next try, when more was typed since", async () => {
    const { sent, held, back } = await firstTry({ mode: "draft" });
    expect(await submitClinicianForm(input({ mode: "draft", view: more, unsure: sent }), back)).toEqual({ ok: true, warning: null, draft: held[0] });
    expect(vi.mocked(back.patch).mock.calls.map(([uuid, body]) => [uuid, body.observations])).toEqual([
      ["new-1", { "PS Clinician case notes": "Seen today, and again." }],
    ]);
    expect(back.create).not.toHaveBeenCalled();
  });

  it("does not stop the submit that follows an automatic save", async () => {
    const { sent, held, back } = await firstTry({ mode: "draft" });
    expect(await submitClinicianForm(input({ unsure: sent }), back)).toEqual({ ok: true, warning: null });
    expect(held.map((v) => v.observations?.["PS Clinician form status"])).toEqual(["Submitted"]);
  });

  // A half-made edit is never written into a form that counts as submitted: it waits for Update.
  it("of a submit, is found by the automatic save after it, which writes nothing over it and books the visit that follows", async () => {
    const { sent, held, back } = await firstTry({ formKey: "assessment" });
    const result = await submitClinicianForm(input({ formKey: "assessment", mode: "draft", view: more, unsure: sent }), back);
    expect(result).toEqual({ ok: true, warning: null, arrived: true });
    for (const save of [back.create, back.patch]) expect(save).not.toHaveBeenCalled();
    expect(back.adopt).toHaveBeenCalledWith(held[0]);
    expect(back.schedule).toHaveBeenCalledTimes(1);
  });

  it("is still this page's when the app wrote the case's status on the review since", async () => {
    const { sent, held, back } = await firstTry({ existing: opened });
    held[0] = { ...held[0], observations: { ...held[0].observations, "PS Case status": "Open" }, audit: { "Last modified at": "2026-11-23T09:00:00.000Z", "Last modified by": "radiology.desk" } };
    expect(await submitClinicianForm(input({ existing: opened, unsure: sent }), back)).toEqual({ ok: true, warning: null });
  });

  it("is not claimed when the same login has saved something else meanwhile, in another window", async () => {
    const { sent, held, back } = await firstTry({ existing: opened }, { saves: false });
    held[0] = { ...opened, observations: { ...opened.observations, "PS Clinician case notes": "From the other window" }, audit: { "Last modified at": "2026-11-23T08:00:05.000Z", "Last modified by": "dr.one" } };
    const result = await submitClinicianForm(input({ existing: opened, unsure: sent }), back);
    expect(result).toMatchObject({ ok: false, stale: true, message: expect.stringContaining("saved under your own login") });
    expect(back.patch).not.toHaveBeenCalled();
  });

  it("stays in doubt when the next try asks something first, or finds other imaging results, and sends nothing", async () => {
    const { sent, held, back } = await firstTry({ existing: opened }, { saves: false });
    held.push(enc({ ID: "img", "Encounter type": "Breast Imaging and Reports", "Encounter date time": "2026-11-21T09:00:00.000Z", observations: { "PS Mammogram BI-RADS": "BI-RADS 4" } }));
    expect(await submitClinicianForm(input({ existing: opened, unsure: sent }), back)).toMatchObject({ ok: false, unsure: true, imagingNow: held[1] });
  });
});

// Seen on UAT, 23 Dec 2026. Avni reads a visit, changes it and writes all of it back, so of two saves at the same moment
// the later one puts the other's answers back to what they were, after both were told that they went in.
describe("somebody else's save, written by Avni at the same moment", () => {
  const before = enc({
    ID: "f",
    "External ID": "breast-clinician-scr-1",
    "Encounter date time": "2026-11-22T00:00:00.000Z",
    observations: { "PS Clinician form status": "Draft" },
    audit: { "Last modified at": "2026-11-22T00:00:00.000Z", "Last modified by": "dr.one" },
  });
  const [mine, diagnosis] = [notes.concept.name, finalDiagnosis.concept.name];
  /** Avni once such a save has come to its end: `undoes` it wrote the form back as it was before ours, with its own answers. */
  async function overlapped(over: Partial<SubmitInput>, theirs: Partial<EncounterApiResponse>, { undoes = false, by = "dr.two" } = {}) {
    const { held, deps: d } = avni(before);
    d.settled = vi.fn(async () => {
      const on = undoes ? before : held[0];
      held[0] = { ...on, ...theirs, observations: { ...on.observations, ...theirs.observations }, audit: { "Last modified at": "2026-11-23T08:00:01.000Z", "Last modified by": by } };
    });
    return { result: await submitClinicianForm(input({ existing: before, ...over }), d), held, d };
  }

  it("is waited for before the form is looked at again", async () => {
    const { d } = await overlapped({}, {});
    const order = [d.patch, d.settled, d.onSaved].map((f) => vi.mocked(f).mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(vi.mocked(d.visitsNow).mock.invocationCallOrder.filter((n) => n > order[1])).toHaveLength(1);
  });

  it("that undid a submit is said, and nothing counts as saved", async () => {
    for (const mode of ["submit", "draft"] as const) {
      const { result, held, d } = await overlapped({ mode }, { observations: { [diagnosis]: "Benign" } }, { undoes: true });
      expect(result).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two", instead: held[0] });
      expect(d.onSaved).not.toHaveBeenCalled();
      if (mode === "submit")
        expect(result).toHaveProperty(
          "message",
          "This form was saved by dr.two in the same moment, so not all of your answers were saved and the form is a draft again. The page now shows what is saved.",
        );
    }
  });

  it("that left the form a draft is said as well when it came from another window under the same login", async () => {
    const { result } = await overlapped({}, { observations: { [diagnosis]: "Benign" } }, { undoes: true, by: "dr.one" });
    expect(result).toMatchObject({ ok: false, stale: true, why: expect.stringContaining("saved under your own login") });
  });

  it("that only made it a draft again is said, with every answer still there", async () => {
    const { result } = await overlapped({}, { observations: { "PS Clinician form status": "Draft" } });
    expect(result).toMatchObject({
      ok: false,
      stale: true,
      why: "This form was saved by dr.two",
      message: "This form was saved by dr.two in the same moment, so your submit did not stand and the form is a draft again. Check it, then submit it again.",
    });
  });

  it("that gave one of the questions another answer is said, under the same login too", async () => {
    for (const [by, why] of [["dr.two", "This form was saved by dr.two"], ["dr.one", "This form was saved under your own login, in another window or on another computer,"]]) {
      const { result, d } = await overlapped({}, { observations: { [mine]: "Theirs" } }, { by });
      expect(result, by).toMatchObject({ ok: false, stale: true, why, message: `${why} in the same moment, so not all of your answers were saved. The page now shows what is saved.` });
      expect(d.onSaved).not.toHaveBeenCalled();
    }
  });

  it("that discarded the form right after its submit is said, also while some of the answers are still on it", async () => {
    const none = { [mine]: null, "PS Clinician risk classification": null, "PS Clinician form status": "Draft" };
    for (const observations of [{}, none]) {
      const { result, d } = await overlapped({}, { "External ID": "discarded-f", observations });
      expect(result).toMatchObject({ ok: false, stale: true, instead: null });
      expect(result).toHaveProperty("message", "This form was discarded or deleted in the same moment, so your answers were not saved. The page now shows what is saved.");
      expect(d.onSaved).not.toHaveBeenCalled();
    }
  });

  it("books no clinician visit on an assessment that did not stay in", async () => {
    const draft = enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": "Draft" } });
    const { held, deps: d } = avni(draft);
    d.settled = vi.fn(async () => void (held[0] = draft));
    expect(await submitClinicianForm(input({ formKey: "assessment", existing: draft }), d)).toMatchObject({ ok: false, stale: true });
    expect(d.schedule).not.toHaveBeenCalled();
  });

  it("does not matter to a submit whose answers are all there, with theirs beside them", async () => {
    expect((await overlapped({}, { observations: { [diagnosis]: "Benign" } })).result).toEqual({ ok: true, warning: null });
  });

  it("is not suspected when Avni words an answer another way, whoever has saved since", async () => {
    const { held, deps: d } = avni(before);
    inItsOwnWords(d);
    d.settled = vi.fn(async () => void (held[0] = { ...held[0], observations: { ...held[0].observations, [diagnosis]: "Benign" }, audit: { "Last modified by": "dr.two" } }));
    expect(await submitClinicianForm(input({ existing: before }), d)).toEqual({ ok: true, warning: null });
  });

  it("cannot be told when Avni does not answer any more, or does not list a form just made: its answer to the submit stands", async () => {
    const { deps: d } = avni(before);
    d.settled = vi.fn(async () => void vi.mocked(d.visitsNow).mockRejectedValue(lost()));
    expect(await submitClinicianForm(input({ existing: before }), d)).toEqual({ ok: true, warning: null });
    const { deps: unlisted } = avni();
    unlisted.visitsNow = vi.fn().mockResolvedValue([]);
    expect(await submitClinicianForm(input(), unlisted)).toEqual({ ok: true, warning: null });
  });
});

// The next automatic save, or the submit, has to build on the version this one got, and Avni's answer to a save does not carry it.
describe("an automatic save", () => {
  const draft = (over: Partial<SubmitInput> = {}) => input({ formKey: "assessment", mode: "draft", ...over });

  it("hands back the form as Avni holds it now", async () => {
    const { held, deps: d } = avni();
    expect(await submitClinicianForm(draft(), d)).toEqual({ ok: true, warning: null, draft: held[0] });
  });

  it("is not confirmed when that version cannot be read, or Avni does not list the form", async () => {
    for (const again of [() => Promise.reject(lost()), () => Promise.resolve([])]) {
      const { deps: d } = avni();
      d.visitsNow = vi.fn().mockResolvedValueOnce([]).mockImplementation(again);
      expect(await submitClinicianForm(draft(), d)).toMatchObject({ ok: false, retry: true, unsure: true });
      expect(d.onSaved).not.toHaveBeenCalled();
    }
  });

  /** A draft that another save follows before the form is read again. */
  async function followedBy(observations: Record<string, unknown>, by: string) {
    const { held, deps: d } = avni();
    d.settled = vi.fn(async () => void (held[0] = { ...held[0], observations: { ...held[0].observations, ...observations }, audit: { "Last modified at": "2026-12-22T10:00:09.000Z", "Last modified by": by } }));
    return { result: await submitClinicianForm(draft(), d), d };
  }

  it("is not built on when its answers were replaced before the form was read again, under the same login too", async () => {
    for (const [by, message] of [["dr.two", "saved by dr.two"], ["dr.one", "saved under your own login"]]) {
      const { result, d } = await followedBy({ "PS Clinician case notes": "Theirs" }, by);
      expect(result, by).toMatchObject({ ok: false, stale: true, message: expect.stringContaining(message) });
      expect(d.onSaved).not.toHaveBeenCalled();
    }
  });

  it("is not built on when a colleague's answers came beside its own, and says whose they are", async () => {
    const { result, d } = await followedBy({ "PS Height cm": 158 }, "dr.two");
    expect(result).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
    expect(d.onSaved).toHaveBeenCalledTimes(1); // the lists show both
  });

  // The page would not have known of their answers, and its next save would have wiped them.
  it("is not built on when somebody else saved the form between the look before it and the save: both are in Avni then", async () => {
    const visit = (observations: Record<string, unknown>) =>
      enc({ ID: "a", "Encounter type": "Breast Cancer Risk Assessment", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Assessment form status": "Draft", ...observations } });
    for (const theirs of [{ "PS Height cm": 158 }, { "PS Assessment form status": "Submitted" }]) {
      const { held, deps: d } = avni(visit({}));
      const patch = d.patch;
      d.patch = vi.fn((uuid, body) => {
        held[0] = visit(theirs);
        return patch(uuid, body);
      });
      expect(await submitClinicianForm(draft({ existing: visit({}) }), d)).toMatchObject({ ok: false, stale: true, why: "This form was saved by someone else" });
      expect(held[0].observations).toMatchObject({ "PS Clinician case notes": "Seen today.", ...theirs });
      expect(d.onSaved).toHaveBeenCalledTimes(1); // the lists show both
    }
  });

  // The case goes by the draft that is further on (breastList.ts), and this one just fell behind.
  it("stays with the draft it was typed on when another one of the case holds more after it", async () => {
    const imagingForm = parseForm(imagingJson);
    const coded = (name: string, answer: string) => {
      const { concept } = allElements(imagingForm).find((e) => e.concept.name === name)!;
      return { [concept.uuid]: concept.answers.find((a) => a.name === answer)!.uuid };
    };
    const imaging = (ID: string, reference: string, birads: string) =>
      enc({
        ID,
        "External ID": reference,
        "Encounter type": "Breast Imaging and Reports",
        "Encounter date time": "2026-11-22T00:00:00.000Z",
        observations: { "PS Imaging form status": "Draft", "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": birads },
        audit: { "Last modified at": "2026-11-22T00:00:00.000Z" },
      });
    const [opened, other] = [imaging("i", "breast-imaging-scr-1", "BI-RADS 5"), imaging("of-a-deleted-screening", "breast-imaging-gone", "BI-RADS 4")];
    const { held, deps: d } = avni(other, opened);
    const performed = coded("PS Imaging performed", "Ultrasound");
    const before = viewOf({ ...performed, ...coded("PS Ultrasound BI-RADS", "BI-RADS 5") });
    const loaded = { answers: before.answers, unmapped: new Set<string>() };
    const result = await submitClinicianForm(draft({ formKey: "imaging", form: imagingForm, view: viewOf(performed), existing: opened, saved: before, loaded }), d);
    expect(result).toEqual({ ok: true, warning: null, draft: held[1] });
    expect(held[1].observations).not.toHaveProperty("PS Ultrasound BI-RADS");
  });

  // An answer that Avni words another way than it was sent must not read as somebody else's change.
  it("counts as saved however Avni words an answer", async () => {
    const { held, deps: d } = avni();
    inItsOwnWords(d);
    expect(await submitClinicianForm(draft(), d)).toEqual({ ok: true, warning: null, draft: held[0] });
  });
});

describe("a form that was changed after the page was opened", () => {
  const before = enc({ ID: "f", "Encounter date time": "2026-11-22T00:00:00.000Z", observations: { "PS Clinician case notes": "Old" } });

  // 23 Dec 2026: a submit looked at its form, then read the case's other form, and then wrote. On a slow line it wrote over
  // what a colleague had saved in between, and both were told that they had saved.
  it("is noticed also when that happened while the submit read the case's other form", async () => {
    for (const [formKey, other] of [["clinician", "imaging"], ["imaging", "clinician"]] as const) {
      const opened = { ...before, "Encounter type": BREAST_VISITS[formKey].name };
      const { held, deps: d } = avni(opened);
      const { visitsNow } = d;
      d.visitsNow = vi.fn(async (of) => {
        const visits = await visitsNow(of);
        if (of === other) held[0] = { ...opened, observations: { "PS Clinician case notes": "New" }, audit: { "Last modified at": "2026-11-23T07:59:00.000Z", "Last modified by": "dr.two" } };
        return visits;
      });
      expect(await submitClinicianForm(input({ formKey, existing: opened }), d), formKey).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
      expect(d.patch).not.toHaveBeenCalled();
    }
  });

  // 23 Dec 2026: a colleague discarded the draft and began it anew, and the page said that they had saved the form.
  it("says that another one has taken its place, and who began that one", async () => {
    const filledIn = { "External ID": "discarded-other" }; // a draft that dr.two had thrown away, filled in since
    for (const [by, who, over] of [["dr.two", "by dr.two,"], ["dr.one", "under your own login, in another window or on another computer,"], [undefined, "by someone else,"], ["dr.two", "by dr.three,", filledIn]] as const) {
      const other = { ...before, ...over, ID: "other", audit: { "Created by": by, "Last modified by": "dr.three", "Last modified at": "2026-11-23T07:00:00.000Z" } };
      expect(await submitClinicianForm(input({ existing: before }), deps({}, other))).toEqual({
        ok: false,
        stale: true,
        why: `This form was replaced by another one, begun ${who}`,
        instead: other,
        message: `This form was replaced by another one, begun ${who} after you opened this page, so your answers were not saved. The page now shows what is saved.`,
      });
    }
  });

  it("says when it was changed under the same login, not that it was somebody else", async () => {
    const d = deps({}, { ...before, observations: { "PS Clinician case notes": "New" }, audit: { "Last modified at": "2026-11-23T07:00:00.000Z", "Last modified by": "dr.one" } });
    expect(await submitClinicianForm(input({ existing: before }), d)).toEqual({
      ok: false,
      stale: true,
      why: "This form was saved under your own login, in another window or on another computer,",
      instead: expect.objectContaining({ ID: "f" }),
      message:
        "This form was saved under your own login, in another window or on another computer, after you opened this page, so your answers were not saved. The page now shows what is saved.",
    });
    expect(d.patch).not.toHaveBeenCalled();
  });
});

describe("a save that Avni answered with an error", () => {
  const failing = async (err: unknown) => (await submitClinicianForm(input(), deps({ create: vi.fn().mockRejectedValue(err) }))) as { ok: boolean; retry?: boolean; unsure?: boolean };

  it("may be tried again when Avni was busy or had a fault, and not when it refused", async () => {
    for (const status of [408, 429, 500, 503]) expect([status, await failing(answered(status))]).toEqual([status, expect.objectContaining({ ok: false, retry: true })]);
    for (const status of [400, 401, 403, 409]) expect([status, (await failing(answered(status))).retry]).toEqual([status, undefined]);
    expect((await failing(new SignInEnded("NO_ID_TOKEN"))).retry).toBeUndefined();
  });

  it("leaves no doubt after a refusal", async () => {
    for (const status of [403, 429]) expect((await failing(answered(status))).unsure).toBeUndefined();
  });

  // It read as a missing right: the form was not saved by itself again, also once the minute was over.
  it("may be tried again when the site was turned away for being too busy, and does not say that a right is missing", async () => {
    const message = "The form was not saved: Avni is refusing requests from this site for a moment. Your changes are kept in this browser; wait a minute, then try again.";
    for (const err of [turnedAway(), answered(429)]) {
      expect(await failing(err)).toEqual({ ok: false, retry: true, message });
      expect(await submitClinicianForm(input(), deps({ visitsNow: vi.fn().mockRejectedValue(err) }))).toEqual({ ok: false, retry: true, message });
    }
  });

  it("may be tried again, without any doubt, when the sign-in could not be renewed for want of a connection: nothing had left", async () => {
    for (const err of [new TypeError("Failed to fetch"), Object.assign(new Error("A network error has occurred."), { name: "NetworkError" })]) {
      expect(await submitClinicianForm(input(), deps({ visitsNow: vi.fn().mockRejectedValue(err) }))).toEqual({ ok: false, retry: true, message: NOT_SAVED });
      expect(await failing(err)).toEqual({ ok: false, retry: true, message: NOT_SAVED });
    }
  });
});

// PE-414: the review is not saved by itself, so its visit is dated when it is submitted, not when a draft of it was first kept.
describe("the date of a clinician review", () => {
  const draft = enc({ ID: "rev", "Encounter date time": "2026-11-21T10:00:00.000Z", observations: { "PS Clinician form status": "Draft" } });

  it("is the day it is submitted, and does not move at a later update", () => {
    expect(buildSubmission(input({ existing: draft })).body["Encounter date time"]).toBe(now.toISOString());
    const done = { ...draft, observations: { "PS Clinician form status": "Submitted" } };
    expect(buildSubmission(input({ existing: done })).body["Encounter date time"]).toBe("2026-11-21T10:00:00.000Z");
  });

  it("stays the day the first draft was saved for the other two forms", () => {
    const assessment = { ...draft, observations: { "PS Assessment form status": "Draft" } };
    expect(buildSubmission(input({ formKey: "assessment", existing: assessment })).body["Encounter date time"]).toBe("2026-11-21T10:00:00.000Z");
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
