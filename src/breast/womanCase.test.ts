import { describe, expect, it } from "vitest";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import riskJson from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import screeningJson from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import clinicianJson from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingJson from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import { allElements, parseForm } from "@/forms/engine/formDef";
import { isVisible } from "@/forms/engine/ruleRunner";
import { bookedVisitFor, changedSince, openedView, rulesDate, withFresh, withSaved, type WomanCase } from "./womanCase";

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
  const forms = { screening: parseForm(screeningJson), assessment: parseForm(riskJson), imaging: parseForm(imagingJson), clinician: parseForm(clinicianJson) };
  const el = (form: keyof typeof forms, name: string) => allElements(forms[form]).find((e) => e.concept.name === name)!;
  const made = (ID: string, type: string, on: string, observations: Record<string, unknown>) =>
    ({ ID, "Encounter type": type, "Encounter date time": on, "Cancel date time": null, observations }) as unknown as EncounterApiResponse;
  const screening = (observations: Record<string, unknown>) => made("s", "Breast Cancer Screening", "2026-12-01T05:00:00.000Z", observations);
  const assessment = made("a", "Breast Cancer Risk Assessment", "2026-12-02T05:00:00.000Z", { "PS Height cm": 158, "PS Age at PCOS diagnosis years": 24 });
  const woman = (s: EncounterApiResponse, a: EncounterApiResponse | null): WomanCase => ({
    screening: s,
    subject: { ID: "w", observations: { Gender: "Female", "Date of birth": "1980-01-01" } } as unknown as SubjectApiResponse,
    forms,
    visits: { screening: [s], assessment: a ? [a] : [], imaging: [], clinician: [] },
    submitted: { assessment: a, imaging: null, clinician: null },
    booked: { assessment: null, imaging: null, clinician: null },
    nextReferralAt: null,
    earlier: [],
    newerScreening: false,
    placesOf: () => [{ uuid: "h1", name: "Devanahalli MC", type: "Mammography Centre" }],
    placesFailed: false,
  });
  const [height, pcosAge, institution] = ["PS Height cm", "PS Age at PCOS diagnosis years", "PS Institution"].map((n) => el("assessment", n));

  it("reads the saved answers by the rules as they stand now, and keeps the ones the screening has closed since", () => {
    const yes = openedView(woman(screening({ "PS PCOS diagnosed": "Yes" }), assessment), "assessment");
    expect(yes.answers).toMatchObject({ [height.concept.uuid]: 158, [pcosAge.concept.uuid]: 24 });
    const no = openedView(woman(screening({ "PS PCOS diagnosed": "No" }), assessment), "assessment");
    expect(isVisible(no.statuses, pcosAge)).toBe(false);
    expect(no.answers[pcosAge.concept.uuid]).toBeUndefined();
    expect(no.kept[pcosAge.concept.uuid]).toBe(24);
  });

  // Read as of the form's own date, the rules would not see such a screening, and the answers it opens would be hidden.
  it("shows the answers the screening opens also when its date was corrected to one after the form's", () => {
    const moved = { ...screening({ "PS PCOS diagnosed": "Yes" }), "Encounter date time": "2026-12-05T05:00:00.000Z" };
    expect(openedView(woman(moved, assessment), "assessment").answers[pcosAge.concept.uuid]).toBe(24);
  });

  it("starts a form never saved with the only hospital of the area filled in", () => {
    expect(openedView(woman(screening({}), null), "assessment").answers[institution.concept.uuid]).toBe("h1");
  });

  it("is worked out once for each reading of the case, and again after a save", () => {
    const w = woman(screening({}), assessment);
    expect(openedView(w, "assessment")).toBe(openedView(w, "assessment"));
    const later = withSaved(w, "assessment", { ...assessment, observations: { "PS Height cm": 160 } });
    expect(openedView(later, "assessment").answers[height.concept.uuid]).toBe(160);
  });
});
