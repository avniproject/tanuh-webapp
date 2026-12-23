import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import type { Answers } from "@/forms/engine/answers";
import { isVisible } from "@/forms/engine/ruleRunner";
import { el, given, made, womanWith } from "./__fixtures__/womanCase";
import { allInAvni, bookedVisitFor, changedSince, formBehind, openedView, reviewUnbooked, rulesDate, viewOf, withFresh, withHospital, withSaved, type WomanCase } from "./womanCase";

// Mark case complete reads the case again first: it must not complete a case a colleague has changed
// since this page was opened (a biopsy marked as advised keeps the case open).
const visit = (id: string, modified: string) => ({ ID: id, audit: { "Last modified at": modified } }) as unknown as EncounterApiResponse;
const forms = (over: Partial<Record<"assessment" | "imaging" | "clinician", EncounterApiResponse | null>> = {}, screening = visit("s", "t1")) => ({
  screening,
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

  it("is true when the screening was corrected on the phone, which can change the risk the case was judged on", () => {
    expect(changedSince(forms(), forms({}, visit("s", "t2")))).toBe(true);
  });
});

describe("formBehind", () => {
  const imaging = (ID: string, observations: Record<string, unknown>) => ({ ...made("imaging", ID, "2026-12-02T05:00:00.000Z", observations), "External ID": `breast-imaging-${ID}` });
  const submitted = imaging("s", { "PS Imaging form status": "Submitted" });
  const draft = imaging("gone", { "PS Imaging form status": "Draft", "PS Biopsy status": "Advised – not yet done" });

  it("is the form the case shows once the one it shows now is discarded, or null", () => {
    const woman = womanWith({ "PS Refer for breast care": "Yes" }, { imaging: draft });
    expect(formBehind(woman, "imaging")).toBeNull();
    expect(formBehind({ ...woman, visits: { ...woman.visits, imaging: [submitted, draft] } }, "imaging")).toBe(submitted);
    expect(formBehind(woman, "clinician")).toBeNull();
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

// A colleague submits the imaging results while a clinician writes the review: the results are read again under the open form.
describe("withFresh", () => {
  const opened = {
    forms: "the forms as opened",
    visits: { screening: [], assessment: [], imaging: [], clinician: [visit("b", "t1")] },
    submitted: { assessment: null, imaging: null, clinician: null },
    booked: { assessment: null, imaging: null, clinician: visit("b", "t1") },
    newerScreening: false,
    nextReferralAt: null,
    earlier: [],
  } as unknown as WomanCase;
  const now = {
    forms: "the forms as read again",
    visits: { screening: [], assessment: [visit("a", "t2")], imaging: [visit("i", "t2")], clinician: [visit("b", "t2")] },
    submitted: { assessment: visit("a", "t2"), imaging: visit("i", "t2"), clinician: visit("b", "t2") },
    booked: { assessment: null, imaging: null, clinician: null },
    newerScreening: true,
    nextReferralAt: "2026-12-22T05:00:00.000Z",
    earlier: [{ screeningUuid: "s0" }],
  } as unknown as WomanCase;

  it("takes in the other forms as Avni now holds them", () => {
    const fresh = withFresh(opened, now, "clinician");
    expect(fresh.submitted.imaging).toEqual(visit("i", "t2"));
    expect(fresh.submitted.assessment).toEqual(visit("a", "t2"));
    expect(fresh.visits.imaging).toEqual([visit("i", "t2")]);
    expect(fresh.newerScreening).toBe(true);
    expect(fresh.nextReferralAt).toBe(now.nextReferralAt);
    expect(fresh.earlier).toEqual(now.earlier);
  });

  it("leaves the form being filled in as it was opened, so saving it still notices a colleague's save", () => {
    const fresh = withFresh(opened, now, "clinician");
    expect(fresh.submitted.clinician).toBeNull();
    expect(fresh.booked.clinician).toEqual(visit("b", "t1"));
    expect(fresh.visits.clinician).toEqual([visit("b", "t1")]);
    expect(fresh.forms).toBe(opened.forms);
  });
});

describe("rulesDate: the date a form's rules run as of", () => {
  const on = (date: string | null) => ({ "Encounter date time": date }) as unknown as EncounterApiResponse;
  const now = new Date("2026-12-22T08:00:00.000Z");

  it("is the form's own date, or now for a form not saved yet", () => {
    expect(rulesDate(on("2026-12-01T05:00:00.000Z"), on("2026-12-05T05:00:00.000Z"), now).toISOString()).toBe("2026-12-05T05:00:00.000Z");
    expect(rulesDate(on("2026-12-01T05:00:00.000Z"), null, now)).toEqual(now);
    expect(rulesDate(on("2026-12-01T05:00:00.000Z"), on(null), now)).toEqual(now);
  });

  // The rules read the visits before that date, so a screening moved to a later date would be left out.
  it("is just after the screening, when its date was corrected to one after the form's", () => {
    expect(rulesDate(on("2026-12-10T05:00:00.000Z"), on("2026-12-05T05:00:00.000Z"), now).toISOString()).toBe("2026-12-10T05:00:00.001Z");
    expect(rulesDate(on("2026-12-23T05:00:00.000Z"), null, now).toISOString()).toBe("2026-12-23T05:00:00.001Z");
  });
});

describe("bookedVisitFor", () => {
  const booked = (ID: string, earliest: string, over: Record<string, unknown> = {}) =>
    ({ ID, "Encounter date time": null, "Cancel date time": null, "Earliest scheduled date": earliest, Voided: false, ...over }) as unknown as EncounterApiResponse;
  const [older, newer] = [booked("older", "2026-11-20T00:00:00.000Z"), booked("newer", "2026-12-20T00:00:00.000Z")];

  it("takes the open visit that was booked before her next referral, never one booked for the later case", () => {
    expect(bookedVisitFor([newer, older], "2026-12-10T05:00:00.000Z")?.ID).toBe("older");
    expect(bookedVisitFor([newer], "2026-12-10T05:00:00.000Z")).toBeNull();
  });

  it("takes any open visit for her newest case, and none that is done or cancelled", () => {
    expect(bookedVisitFor([older], null)?.ID).toBe("older");
    expect(bookedVisitFor([booked("x", "2026-11-20T00:00:00.000Z", { "Cancel date time": "2026-11-21T00:00:00.000Z" })], null)).toBeNull();
  });
});

// The form as the page opens it, by which a change, an unsent copy and an automatic save are judged.
describe("openedView", () => {
  const assessment = made("assessment", "a", "2026-12-02T05:00:00.000Z", { "PS Height cm": 158, "PS Age at PCOS diagnosis years": 24 });
  const [height, pcosAge, institution] = ["PS Height cm", "PS Age at PCOS diagnosis years", "PS Institution"].map((n) => el("assessment", n));

  it("reads the saved answers by the rules as they stand now, and keeps the ones the screening has closed since", () => {
    const yes = openedView(womanWith({ "PS PCOS diagnosed": "Yes" }, { assessment }), "assessment");
    expect(yes.answers).toMatchObject({ [height.concept.uuid]: 158, [pcosAge.concept.uuid]: 24 });
    const no = openedView(womanWith({ "PS PCOS diagnosed": "No" }, { assessment }), "assessment");
    expect(isVisible(no.statuses, pcosAge)).toBe(false);
    expect(no.answers[pcosAge.concept.uuid]).toBeUndefined();
    expect(no.kept[pcosAge.concept.uuid]).toBe(24);
  });

  // Read as of the form's own date, the rules would not see such a screening, and the answers it opens would be hidden.
  it("shows the answers the screening opens also when its date was corrected to one after the form's", () => {
    const moved = womanWith({ "PS PCOS diagnosed": "Yes" }, { assessment }, "2026-12-05T05:00:00.000Z");
    expect(openedView(moved, "assessment").answers[pcosAge.concept.uuid]).toBe(24);
  });

  it("starts a form never saved with the only hospital of the area filled in", () => {
    expect(openedView(womanWith({}), "assessment").answers[institution.concept.uuid]).toBe("h1");
  });

  it("leaves the hospital open on a form saved without one, also when it is drawn from this browser's copy", () => {
    const woman = womanWith({}, { assessment });
    const copy = { ...openedView(woman, "assessment").kept, ...given("assessment", "PS Height cm", 160) };
    expect(withHospital(woman, "assessment", copy)).toEqual(copy);
    expect(withHospital(womanWith({}), "assessment", copy)[institution.concept.uuid]).toBe("h1"); // never saved
  });

  it("is worked out once for each reading of the case, and again after a save", () => {
    const w = womanWith({}, { assessment });
    expect(openedView(w, "assessment")).toBe(openedView(w, "assessment"));
    const later = withSaved(w, "assessment", { ...assessment, observations: { "PS Height cm": 160 } });
    expect(openedView(later, "assessment").answers[height.concept.uuid]).toBe(160);
  });
});

// By this a copy is kept in the browser or goes, and signing out warns of it or not.
describe("allInAvni: whether a form as it stands holds nothing that is only here", () => {
  const assessment = made("assessment", "a", "2026-12-02T05:00:00.000Z", { "PS Height cm": 158, "PS Institution": { "Mammography Centre": "Devanahalli MC", Taluk: "Devanahalli" } });
  const woman = womanWith({}, { assessment });
  const saved = openedView(woman, "assessment").kept;
  const says = (answers: Answers, sent?: boolean) => allInAvni(woman, "assessment", viewOf(woman, "assessment", { ...saved, ...answers }), sent);

  it("is so while no answer differs from what is saved", () => {
    expect(says({})).toBe(true);
    expect(says(given("assessment", "PS Height cm", 160))).toBe(false);
    expect(says(given("assessment", "PS Height cm", 160), true)).toBe(true); // just sent
  });

  // A hospital is picked by its id, and Avni answers with its name.
  it("takes the hospital picked for the one that is saved, if they are the same", () => {
    expect(says(given("assessment", "PS Institution", "h1"))).toBe(true);
    expect(says(given("assessment", "PS Institution", "h2"))).toBe(false);
  });

  it("is not so while a file or a result is held only here, under a question that is hidden now", () => {
    const imaging = womanWith({}, { imaging: made("imaging", "i", "2026-12-02T05:00:00.000Z", { "PS Imaging performed": "Ultrasound" }) });
    const view = viewOf(imaging, "imaging", { ...openedView(imaging, "imaging").kept, ...given("imaging", "PS Left CC mammogram DICOM", ["https://b/1.dcm"]) });
    expect(allInAvni(imaging, "imaging", view)).toBe(false);
    expect(allInAvni(imaging, "imaging", view, true)).toBe(false);
  });
});

// SF015: a booking that failed was never tried again, and the phone never showed her as due.
describe("reviewUnbooked: whether a submitted assessment has led to no clinician visit", () => {
  const assessed = (status: string) => made("assessment", "a", "2026-12-02T05:00:00.000Z", { "PS Assessment form status": status });
  const review = (over: Partial<EncounterApiResponse>) => ({ ...made("clinician", "c", "2026-12-02T06:00:00.000Z", {}), ...over }) as EncounterApiResponse;
  const at = (woman: WomanCase, over: Partial<WomanCase> = {}) => reviewUnbooked({ ...woman, ...over });
  const submitted = womanWith({}, { assessment: assessed("Submitted") });

  it("is so when none is booked, saved or called off", () => {
    expect(at(submitted)).toBe(true);
    expect(at(submitted, { booked: { ...submitted.booked, clinician: review({ "Encounter date time": null }) } })).toBe(false);
    expect(at(womanWith({}, { assessment: assessed("Submitted"), clinician: review({}) }))).toBe(false);
    const called = (on: string) => ({ visits: { ...submitted.visits, clinician: [review({ "Encounter date time": null, "Cancel date time": on })] } });
    expect(at(submitted, called("2026-12-05T06:00:00.000Z"))).toBe(false);
    expect(at(submitted, called("2026-11-05T06:00:00.000Z"))).toBe(true); // before this screening: her earlier case's
  });

  it("is not so before the assessment is submitted, nor on an earlier case", () => {
    expect(at(womanWith({}))).toBe(false);
    expect(at(womanWith({}, { assessment: assessed("Draft") }))).toBe(false);
    expect(at(submitted, { nextReferralAt: "2026-12-10T05:00:00.000Z" })).toBe(false);
  });
});
