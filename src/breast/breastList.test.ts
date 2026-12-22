import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import type { CatchmentLocationNode } from "@/api/impl";
import {
  TILES,
  buildBreastCases,
  emptyList,
  filterCases,
  formVisitFor,
  inFacilities,
  inTab,
  keptHospital,
  listLine,
  mayOpenCase,
  nextText,
  openCount,
  referredInArea,
  tileCount,
} from "./breastList";
import type { Draft } from "./drafts";

let n = 0;
const visit = (
  type: string,
  subject: string,
  daysAgo: number | null,
  observations: Record<string, unknown> = {},
  extra: Partial<EncounterApiResponse> = {},
): EncounterApiResponse => ({
  ID: `enc-${++n}`,
  "Subject ID": subject,
  "Subject external ID": null,
  "Subject type": "Patient",
  Voided: false,
  "External ID": null,
  "Encounter type": type,
  "Encounter date time": daysAgo === null ? null : new Date(Date.UTC(2026, 10, 23) - daysAgo * 86400000).toISOString(),
  "Earliest scheduled date": null,
  "Max scheduled date": null,
  "Cancel date time": null,
  observations,
  ...extra,
});
const referred = (extra: Record<string, unknown> = {}) => ({
  "PS Refer for breast care": "Yes",
  "PS Any breast symptoms": "No",
  "PS Risk Class": "LOW RISK",
  "PS Age years": 43,
  "Encounter ID": "P4001BCS001",
  ...extra,
});
const screening = (subject: string, daysAgo: number | null, obs: Record<string, unknown> = referred()) =>
  visit("Breast Cancer Screening", subject, daysAgo, obs);
/** Copies of forms kept in this browser: each mark with the saved version it was begun from, or null for a form never saved. */
const copies = (marks: Record<string, string | null>): Map<string, Draft> =>
  new Map(Object.entries(marks).map(([mark, basedOn]) => [mark, { answers: { a: 1 }, savedAt: "2026-11-23T00:00:00.000Z", basedOn }]));
const none = copies({});
const build = (
  s: EncounterApiResponse[],
  r: EncounterApiResponse[] = [],
  c: EncounterApiResponse[] = [],
  drafts = none,
  imaging: EncounterApiResponse[] = [],
) => buildBreastCases(s, r, c, drafts, imaging);

describe("buildBreastCases", () => {
  it("lists a referred woman with her id, age, risk and both forms not started", () => {
    const s = screening("w1", 5);
    expect(build([s])).toEqual([
      {
        screeningUuid: s.ID,
        subjectUuid: "w1",
        subjectId: "P4001",
        caseId: "P4001BCS001",
        screenedOn: s["Encounter date time"],
        age: 43,
        risk: "LOW RISK",
        hospital: null,
        facilityPath: null,
        reason: "FLW decision",
        assessment: "not_started",
        clinician: "not_started",
        imaging: "not_started",
        imagingDraft: false,
        clinicianWaitsForImaging: true,
        biopsyWait: null,
        progress: [
          { label: "Detailed assessment", state: "pending" },
          { label: "Imaging results", state: "pending" },
          { label: "Clinician review", state: "pending" },
        ],
        nextPending: { label: "Detailed assessment", state: "pending" },
        unsent: [],
        earlierBiopsy: null,
        completed: false,
      },
    ]);
  });

  it("leaves out a woman who was not referred, a screening not yet done, and a voided one", () => {
    const cases = build([
      screening("w1", 5, referred({ "PS Refer for breast care": "No" })),
      screening("w2", null),
      visit("Breast Cancer Screening", "w3", 2, referred(), { Voided: true }),
    ]);
    expect(cases).toEqual([]);
  });

  // PE-414 (18 Dec): the form's decision rule refers a woman by writing ["Yes"], as Avni stores every
  // coded decision as a list; the health worker's own answer is "Yes". Both are a referral.
  it("lists a woman the form referred automatically, whose referral comes back as a list", () => {
    const auto = screening("w1", 5, referred({ "PS Refer for breast care": ["Yes"], "PS Any breast symptoms": ["Yes"] }));
    const byHand = screening("w2", 4);
    const listNo = screening("w3", 3, referred({ "PS Refer for breast care": ["No"] }));
    const empty = screening("w4", 2, referred({ "PS Refer for breast care": [] }));
    const cases = build([auto, byHand, listNo, empty]);
    expect(cases.map((c) => c.subjectUuid).sort()).toEqual(["w1", "w2"]);
    expect(cases.find((c) => c.subjectUuid === "w1")!.reason).toBe("Red-flag symptom");
  });

  it("takes an automatic referral as the woman's newest referring screening", () => {
    const older = screening("w1", 9);
    const newer = screening("w1", 2, referred({ "PS Refer for breast care": ["Yes"], "Encounter ID": "P4001BCS002" }));
    expect(build([older, newer]).map((c) => c.caseId)).toEqual(["P4001BCS002"]);
  });

  it("shows only the newest referring screening of a woman screened twice", () => {
    const old = screening("w1", 40);
    const recent = screening("w1", 3, referred({ "Encounter ID": "P4001BCS002", "PS Risk Class": "HIGH RISK" }));
    const cases = build([old, recent]);
    expect(cases.map((c) => c.screeningUuid)).toEqual([recent.ID]);
    expect(cases[0].risk).toBe("HIGH RISK");
  });

  it("does not count a form filled before that screening as done", () => {
    const s = screening("w1", 3);
    const before = visit("Breast Cancer Risk Assessment", "w1", 30);
    expect(build([s], [before])[0].assessment).toBe("not_started");
  });

  it("counts a form completed after the screening as submitted, and one only booked as not started", () => {
    const s = screening("w1", 10);
    const done = visit("Breast Cancer Risk Assessment", "w1", 2);
    const booked = visit("Breast Clinician Assessment", "w1", null, {}, { "Earliest scheduled date": "2026-11-21T00:00:00Z" });
    const c = build([s], [done], [booked])[0];
    expect([c.assessment, c.clinician]).toEqual(["submitted", "not_started"]);
  });

  it("shows a draft kept in this browser, until the form is submitted", () => {
    const s = screening("w1", 10);
    const drafts = copies({ [`${s.ID}|assessment`]: null, [`${s.ID}|clinician`]: null });
    const done = visit("Breast Cancer Risk Assessment", "w1", 2);
    const c = build([s], [done], [], drafts)[0];
    expect([c.assessment, c.clinician]).toEqual(["submitted", "draft"]);
  });

  it("counts an imaging form kept only in this browser under Drafts in progress, and shows it as a draft", () => {
    const s = screening("w1", 10);
    const cases = build([s], [], [], copies({ [`${s.ID}|imaging`]: null }));
    expect(cases[0].imagingDraft).toBe(true);
    expect(cases[0].imaging).toBe("draft");
    expect(tileCount(cases, "drafts")).toBe(1);
    expect(tileCount(cases, "imaging")).toBe(1); // still pending
  });

  // A biopsy marked as advised on a submitted form, and left without Update, showed nowhere on the list (22 Dec 2026).
  describe("changes to a submitted form that were not sent with Update", () => {
    const s = screening("w1", 10);
    const saved = visit("Breast Cancer Risk Assessment", "w1", 2, {}, { audit: { "Last modified at": "t1" } });
    const caseWith = (basedOn: string | null) => build([s], [saved], [], copies({ [`${s.ID}|assessment`]: basedOn }));

    it("are marked on the form and counted under Drafts in progress", () => {
      const cases = caseWith("t1");
      expect(cases[0].assessment).toBe("submitted");
      expect(cases[0].unsent).toEqual(["assessment"]);
      expect(tileCount(cases, "drafts")).toBe(1);
      expect(tileCount(cases, "assessment")).toBe(0);
    });

    it("are not marked once somebody has saved the form again: the page would not bring them back", () => {
      expect(caseWith("t0")[0].unsent).toEqual([]);
      expect(tileCount(caseWith("t0"), "drafts")).toBe(0);
    });

    it("are not a draft of a form that is gone", () => {
      const cases = build([s], [], [], copies({ [`${s.ID}|assessment`]: "t1" }));
      expect(cases[0].assessment).toBe("not_started");
      expect(tileCount(cases, "drafts")).toBe(0);
    });
  });

  it("names the reason: a symptom first, then the model, else the field worker's decision", () => {
    const reason = (obs: Record<string, unknown>) => build([screening("w", 1, referred(obs))])[0].reason;
    expect(reason({ "PS Any breast symptoms": "Yes", "PS Risk Class": "HIGH RISK" })).toBe("Red-flag symptom");
    expect(reason({ "PS Risk Class": "HIGH RISK" })).toBe("AI high risk");
    expect(reason({})).toBe("FLW decision");
  });

  it("reads the risk class whether Avni returns it as one answer or as a list of one", () => {
    // The screening's decision rule writes it as a list (value: [riskClass]), so the API can return ["HIGH RISK"].
    const risk = (value: unknown) => build([screening("w", 1, referred({ "PS Risk Class": value }))])[0];
    expect(risk(["HIGH RISK"]).risk).toBe("HIGH RISK");
    expect(risk(["HIGH RISK"]).reason).toBe("AI high risk");
    expect(risk(["LOW RISK"]).risk).toBe("LOW RISK");
    expect(risk(undefined).risk).toBeNull();
  });

  it("reads the hospital from the picker, else the typed name", () => {
    const hospital = (obs: Record<string, unknown>) => build([screening("w", 1, referred(obs))])[0].hospital;
    // The server lists the place itself first, then each parent up to the State (ConceptService.checkAndReturnLocationAddress).
    expect(
      hospital({
        "PS Breast referral facility": { "Mammography Centre": "Devanahalli MC", District: "Bengaluru Rural", State: "Karnataka" },
      }),
    ).toBe("Devanahalli MC");
    expect(hospital({ "PS Breast referral other facility": "City Clinic" })).toBe("City Clinic");
    expect(hospital({})).toBeNull();
  });

  it("has no Case ID when the screening carries none, rather than showing part of an internal id", () => {
    const s = screening("0f3c9a1e-aaaa-bbbb-cccc-000000000000", 1, referred({ "Encounter ID": undefined }));
    expect(build([s])[0].caseId).toBeNull();
    expect(filterCases(build([s]), null, "0f3c")).toEqual([]);
  });

  it("puts the newest screening first", () => {
    const a = screening("a", 9);
    const b = screening("b", 1);
    expect(build([a, b]).map((c) => c.subjectUuid)).toEqual(["b", "a"]);
  });
});

// PE-317
describe("imaging, drafts kept in Avni, and completion", () => {
  const mammogram = { "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 2", "PS Breast density": "B · scattered fibroglandular" };
  const imagingVisit = (subject: string, obs: Record<string, unknown>) => visit("Breast Imaging and Reports", subject, 1, obs);
  const one = (imaging: Record<string, unknown> | null, clinicianObs: Record<string, unknown> | null = null) => {
    const s = screening("w1", 10);
    return build(
      [s],
      [visit("Breast Cancer Risk Assessment", "w1", 5)],
      clinicianObs ? [visit("Breast Clinician Assessment", "w1", 1, clinicianObs)] : [],
      none,
      imaging ? [imagingVisit("w1", imaging)] : [],
    )[0];
  };

  it("words the imaging column by what the step still waits for", () => {
    expect(one(null).imaging).toBe("not_started");
    expect(one({ "PS Imaging performed": "Mammogram" }).imaging).toBe("results_pending");
    expect(one({ ...mammogram, "PS Biopsy status": "Done – result awaited" }).imaging).toBe("biopsy_pending");
    expect(one({ ...mammogram, "PS Imaging form status": "Draft" }).imaging).toBe("draft");
    expect(one({ ...mammogram, "PS Imaging form status": "Submitted" }).imaging).toBe("submitted");
    expect(one(mammogram).imaging).toBe("submitted");
  });

  // Rows 22 and 23 of the 21 Dec testing workbook: the tile counts every open case whose biopsy was
  // advised or done and has no result, with the answer words of the live UAT form.
  it("counts a biopsy under Biopsy pending until its result is recorded", () => {
    const biopsy = (status: string, result?: string) => one({ ...mammogram, "PS Biopsy status": status, ...(result ? { "PS Biopsy result": result } : {}) });
    const cases = [
      biopsy("Advised – not yet done"),
      biopsy("Done – result awaited"),
      biopsy("Result available"),
      biopsy("Result available", "Benign"),
      biopsy("Not advised"),
      one(mammogram),
    ];
    expect(tileCount(cases, "biopsy")).toBe(3);
    expect(filterCases(cases, "biopsy", "")).toHaveLength(3);
  });

  // A test case on UAT, 22 Dec 2026: Biopsy status "Not advised", final diagnosis "Suspicious – biopsy advised".
  it("counts a biopsy that only the final diagnosis advises, until its result is recorded", () => {
    const suspicious = { "PS Clinician form status": "Submitted", "PS Final diagnosis": "Suspicious – biopsy advised" };
    const advised = one({ ...mammogram, "PS Biopsy status": "Not advised" }, suspicious);
    expect(tileCount([advised], "biopsy")).toBe(1);
    expect(advised.biopsyWait).toBe("advised_in_review");
    expect(advised.imaging).toBe("biopsy_pending");
    expect(advised.nextPending?.label).toBe("Biopsy result");

    const settled = one({ ...mammogram, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }, suspicious);
    expect(tileCount([settled], "biopsy")).toBe(0);
    expect(settled.nextPending).toBeNull();
  });

  it("keeps a recall pending without counting it under Biopsy pending", () => {
    const recall = one({ ...mammogram, "PS Biopsy status": "Not advised" }, { "PS Final diagnosis": "Incomplete – recall advised" });
    expect(recall.nextPending?.label).toBe("Recall visit");
    expect(tileCount([recall], "biopsy")).toBe(0);
    expect(recall.imaging).toBe("submitted");
  });

  it("names the clinician review before an awaited biopsy result", () => {
    const awaited = { ...mammogram, "PS Biopsy status": "Advised – not yet done" };
    expect(one(awaited).nextPending?.label).toBe("Clinician review");
    expect(one(awaited, { "PS Clinician form status": "Draft" }).nextPending?.label).toBe("Clinician review");
  });

  it("counts a saved imaging draft under Imaging pending, as the case page does", () => {
    expect(tileCount([one({ ...mammogram, "PS Imaging form status": "Draft" })], "imaging")).toBe(1);
    expect(tileCount([one(mammogram)], "imaging")).toBe(0);
  });

  it("holds the clinician assessment until imaging results are in or imaging was not performed", () => {
    expect(one(null).clinicianWaitsForImaging).toBe(true);
    expect(one(mammogram).clinicianWaitsForImaging).toBe(false);
    expect(one({ "PS Imaging performed": "Not performed" }).clinicianWaitsForImaging).toBe(false);
    expect(one({ ...mammogram, "PS Biopsy status": "Advised – not yet done" }).clinicianWaitsForImaging).toBe(false);
  });

  it("reads a form saved to Avni as a draft, and one saved with no status as submitted", () => {
    expect(one(mammogram, { "PS Clinician form status": "Draft" }).clinician).toBe("draft");
    expect(one(mammogram, { "PS Clinician form status": "Submitted" }).clinician).toBe("submitted");
    expect(one(mammogram, {}).clinician).toBe("submitted");
  });

  it("says what the case waits for next", () => {
    expect(one(null).nextPending?.label).toBe("Imaging results");
    expect(one(mammogram).nextPending?.label).toBe("Clinician review");
    expect(one({ ...mammogram, "PS Biopsy status": "Done – result awaited" }, {}).nextPending?.label).toBe("Biopsy result");
    expect(one(mammogram, {}).nextPending).toBeNull();
  });

  it("is not ready to mark complete while Imaging & reports is a draft", () => {
    expect(one({ ...mammogram, "PS Imaging form status": "Draft" }, {}).nextPending).toEqual({ label: "Imaging & reports", state: "draft" });
  });

  it("words the next step for the list's own column", () => {
    expect(nextText(one(null))).toBe("Imaging results");
    expect(nextText(one(mammogram, {}))).toBe("Nothing pending · ready to mark complete");
    expect(nextText(one(mammogram, { "PS Case status": "Completed" }))).toBe("Completed");
    expect(nextText({ ...one(mammogram, {}), unsent: ["imaging"] })).toBe("Changes not submitted");
    expect(nextText({ ...one(null), unsent: ["assessment"] })).toBe("Imaging results");
  });

  it("is completed only once the case is marked complete", () => {
    expect(one(mammogram, {}).completed).toBe(false);
    expect(one(mammogram, { "PS Case status": "Completed" }).completed).toBe(true);
    expect(one(mammogram, { "PS Case status": "Open" }).completed).toBe(false);
  });

  // A biopsy advised after completion was on no list: the case stayed under Completed cases (22 Dec 2026).
  it("brings a completed case back to Open cases and Biopsy pending when a biopsy is advised later", () => {
    const done = { "PS Final diagnosis": "Benign", "PS Case status": "Completed" };
    const advised = one({ ...mammogram, "PS Biopsy status": "Advised – not yet done" }, done);
    expect(inTab([advised], "open")).toHaveLength(1);
    expect(tileCount(inTab([advised], "open"), "biopsy")).toBe(1);
    expect(openCount([advised])).toBe(1);
    // As that test case stands on UAT: closed, with a final diagnosis that advises a biopsy.
    const byDiagnosis = one({ ...mammogram, "PS Biopsy status": "Not advised" }, { ...done, "PS Final diagnosis": "Suspicious – biopsy advised" });
    expect(tileCount(inTab([byDiagnosis], "open"), "biopsy")).toBe(1);
  });

  it("keeps a completed case under Completed cases while no biopsy or recall is pending", () => {
    const done = one({ ...mammogram, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }, { "PS Final diagnosis": "Benign", "PS Case status": "Completed" });
    expect(inTab([done], "completed")).toHaveLength(1);
  });

  it("does not read an imaging visit recorded before this screening", () => {
    const s = screening("w1", 3);
    const old = visit("Breast Imaging and Reports", "w1", 30, mammogram);
    expect(build([s], [], [], none, [old])[0].imaging).toBe("not_started");
  });
});

// 22 Dec 2026: a form belonged to a screening by its date alone. Screened and referred again, a woman's earlier case
// lost its forms to the new one, and its pending biopsy left the list with it.
describe("formVisitFor: the form that answers a screening", () => {
  const s = screening("w1", 20);
  const form = (daysAgo: number, reference: string | null = null, extra: Partial<EncounterApiResponse> = {}) =>
    visit("Breast Imaging and Reports", "w1", daysAgo, {}, { "External ID": reference, ...extra });
  const next = screening("w1", 10)["Encounter date time"]!;

  it("goes by the screening the form names, whatever the dates: a corrected screening date loses no form", () => {
    const before = form(25, `breast-imaging-${s.ID}`);
    expect(formVisitFor(s, [before], null)).toBe(before);
    const afterNext = form(5, `breast-imaging-${s.ID}`);
    expect(formVisitFor(s, [afterNext], next)).toBe(afterNext);
  });

  it("knows the longer reference of a visit that was booked first", () => {
    const review = form(15, `breast-clinician-${s.ID}-visit-1`);
    expect(formVisitFor(s, [review], null)).toBe(review);
  });

  it("never takes a form that names another screening", () => {
    expect(formVisitFor(s, [form(15, "breast-imaging-another"), form(14, `breast-imaging-${s.ID}9`)], null)).toBeNull();
  });

  it("takes a form with no such reference by its date, from this screening up to her next referral", () => {
    const [early, own, late] = [form(21), form(15), form(9)];
    expect(formVisitFor(s, [early, own, late], next)).toBe(own);
    expect(formVisitFor(s, [early, own, late], null)).toBe(late);
    expect(formVisitFor(s, [form(15, "ABC-123")], next)?.["External ID"]).toBe("ABC-123");
  });

  it("takes the newest of several, and no visit that is voided, only booked or another woman's", () => {
    const [older, newer] = [form(15, `breast-imaging-${s.ID}`), form(12)];
    expect(formVisitFor(s, [older, newer], next)).toBe(newer);
    const others = [form(11, null, { Voided: true }), form(11, null, { "Encounter date time": null }), form(11, null, { "Subject ID": "w2" })];
    expect(formVisitFor(s, [older, ...others], next)).toBe(older);
  });
});

describe("a woman screened and referred again", () => {
  const JSS = { "PS Breast referral facility": { "Mammography Centre": "JSS Hospital", District: "Mysuru" } };
  const first = screening("w1", 40, referred({ ...JSS, "Encounter ID": "P4001BCS001" }));
  const second = screening("w1", 5, referred({ ...JSS, "Encounter ID": "P4001BCS002" }));
  const awaiting = { "PS Imaging performed": "Not performed", "PS Biopsy status": "Advised – not yet done" };
  const settled = { ...awaiting, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" };
  const imagingOf = (obs: Record<string, unknown>, daysAgo = 30) => visit("Breast Imaging and Reports", "w1", daysAgo, obs);
  const caseWith = (imaging: EncounterApiResponse[], reviews: EncounterApiResponse[] = [], assessments: EncounterApiResponse[] = []) =>
    build([first, second], assessments, reviews, none, imaging);
  const done = [
    [visit("Breast Clinician Assessment", "w1", 1, { "PS Case status": "Completed" })],
    [visit("Breast Cancer Risk Assessment", "w1", 3)],
  ] as const;

  it("keeps one row, from the newest screening, which says that the earlier case waits for a biopsy", () => {
    const cases = caseWith([imagingOf(awaiting)]);
    expect(cases.map((c) => c.caseId)).toEqual(["P4001BCS002"]);
    expect(cases[0].earlierBiopsy).toEqual({
      screeningUuid: first.ID,
      caseId: "P4001BCS001",
      wait: "to_be_done",
      facilityPath: { "Mammography Centre": "JSS Hospital", District: "Mysuru" },
    });
    expect(cases[0].imaging).toBe("not_started");
    expect(tileCount(cases, "biopsy")).toBe(1);
  });

  it("says nothing once the earlier biopsy has a result, or none was advised", () => {
    expect(caseWith([imagingOf(settled)])[0].earlierBiopsy).toBeNull();
    expect(caseWith([])[0].earlierBiopsy).toBeNull();
    expect(build([second], [], [], none, [imagingOf(awaiting)])[0].earlierBiopsy).toBeNull();
  });

  it("reads each case's own forms: a biopsy of the newer case is not the earlier one's", () => {
    const [c] = caseWith([imagingOf(settled), imagingOf(awaiting, 2)]);
    expect(c.biopsyWait).toBe("to_be_done");
    expect(c.earlierBiopsy).toBeNull();
  });

  it("stays under Open cases while the earlier biopsy is awaited, even when the newer case is complete", () => {
    const newer = { "PS Imaging performed": "Not performed" };
    const waiting = caseWith([imagingOf(awaiting), imagingOf(newer, 2)], [...done[0]], [...done[1]]);
    expect(waiting[0].completed).toBe(true);
    expect(inTab(waiting, "open")).toHaveLength(1);
    expect(inTab(waiting, "completed")).toHaveLength(0);
    expect(nextText(waiting[0])).toBe("Earlier case: biopsy result");
    const over = caseWith([imagingOf(settled), imagingOf(newer, 2)], [...done[0]], [...done[1]]);
    expect(inTab(over, "completed")).toHaveLength(1);
    expect(nextText(over[0])).toBe("Completed");
  });

  it("does not name an earlier case referred outside the user's area", () => {
    const elsewhere = screening("w1", 40, referred({ "PS Breast referral facility": { "Mammography Centre": "KMCH", District: "Mysuru" } }));
    const cases = build([elsewhere, second], [], [], none, [imagingOf(awaiting)]);
    expect(cases[0].earlierBiopsy).not.toBeNull();
    const node = (uuid: string, name: string, type: string, parentUuid: string | null) => ({ uuid, name, type, parentUuid });
    const area = [node("d", "Mysuru", "District", null), node("m", "JSS Hospital", "Mammography Centre", "d")];
    expect(inFacilities(cases, area)[0].earlierBiopsy).toBeNull();
    expect(inFacilities(caseWith([imagingOf(awaiting)]), area)[0].earlierBiopsy?.caseId).toBe("P4001BCS001");
  });
});

describe("tabs, tiles, search and the facility limit", () => {
  const at = (hospital: string, extra: Record<string, unknown> = {}) =>
    referred({ "PS Breast referral facility": { "Mammography Centre": hospital }, ...extra });
  const s1 = screening("w1", 5, at("JSS Hospital", { "Encounter ID": "P4001BCS001", "PS Risk Class": "HIGH RISK" }));
  const s2 = screening("w2", 4, at("JSS Hospital", { "Encounter ID": "P4002BCS001" }));
  const s3 = screening("w3", 3, at("KMCH", { "Encounter ID": "P4003BCS001" }));
  const s4 = screening("w4", 2, referred({ "Encounter ID": "P4004BCS001", "PS Breast referral other facility": "City Clinic" }));
  const mammogram = { "PS Imaging performed": "Not performed" };
  const cases = build(
    [s1, s2, s3, s4],
    [visit("Breast Cancer Risk Assessment", "w2", 1), visit("Breast Cancer Risk Assessment", "w1", 1, { "PS Assessment form status": "Draft" })],
    [visit("Breast Clinician Assessment", "w2", 1, { "PS Case status": "Completed" })],
    none,
    [visit("Breast Imaging and Reports", "w2", 1, mammogram)],
  );
  const node = (uuid: string, name: string, type: string, parentUuid: string | null): CatchmentLocationNode => ({ uuid, name, type, parentUuid });
  const area = [
    node("s", "Karnataka", "State", null),
    node("d", "Mysuru", "District", "s"),
    node("m", "JSS Hospital", "Mammography Centre", "d"),
  ];
  const mine = inFacilities(cases, area);

  it("shows a user only the women referred to a hospital in her area", () => {
    expect(mine.map((c) => c.subjectUuid).sort()).toEqual(["w1", "w2"]);
    expect(inFacilities(cases, [])).toEqual([]);
  });

  it("tells two hospitals of the same name apart by the district they are in", () => {
    const referredTo = (district: string, subject: string) =>
      screening(subject, 1, referred({ "PS Breast referral facility": { "Mammography Centre": "District Hospital", District: district, State: "Karnataka" } }));
    const both = build([referredTo("Mysuru", "mysuru"), referredTo("Mandya", "mandya")]);
    const mysuru = [...area, node("dh", "District Hospital", "Mammography Centre", "d")];
    expect(inFacilities(both, mysuru).map((c) => c.subjectUuid)).toEqual(["mysuru"]);
  });

  it("matches the place by its kind, and never a hospital typed in by name", () => {
    // A district called KMCH is not the KMCH mammography centre; a typed "City Clinic" is no place at all.
    const lookalikes = [...area, node("k", "KMCH", "District", "s"), node("c", "City Clinic", "Mammography Centre", "d")];
    expect(inFacilities(cases, lookalikes).map((c) => c.subjectUuid).sort()).toEqual(["w1", "w2"]);
  });

  it("judges one screening the same way, for the case page opened by its address", () => {
    const answer = (hospital: string) => ({ "PS Breast referral facility": { "Mammography Centre": hospital, District: "Mysuru" } });
    expect(referredInArea(answer("JSS Hospital"), area)).toBe(true);
    expect(referredInArea(answer("KMCH"), area)).toBe(false);
    expect(referredInArea({ "PS Breast referral other facility": "JSS Hospital" }, area)).toBe(false);
    expect(referredInArea({}, area)).toBe(false);
    expect(referredInArea(undefined, area)).toBe(false);
  });

  describe("mayOpenCase: the case page's check, by the screening in its address", () => {
    const at = (subject: string, daysAgo: number, hospital: string, extra: Partial<EncounterApiResponse> = {}, obs: Record<string, unknown> = {}) =>
      visit("Breast Cancer Screening", subject, daysAgo, referred({ "PS Breast referral facility": { "Mammography Centre": hospital, District: "Mysuru" }, ...obs }), extra);

    it("opens a case the form referred automatically, whose referral comes back as a list", () => {
      const s = at("w", 3, "JSS Hospital", {}, { "PS Refer for breast care": ["Yes"] });
      expect(mayOpenCase(s, [s], area)).toBe(true);
      const elsewhere = at("w", 1, "KMCH", {}, { "PS Refer for breast care": ["Yes"] });
      expect(mayOpenCase(s, [s, elsewhere], area)).toBe(false);
    });

    it("opens a case referred to a hospital in her area", () => {
      const s = at("w", 3, "JSS Hospital");
      expect(mayOpenCase(s, [s], area)).toBe(true);
      expect(mayOpenCase(at("w", 3, "KMCH"), [], area)).toBe(false);
    });

    it("refuses an older screening's address once the woman was screened again and referred elsewhere", () => {
      // The page shows and saves her newest forms, which now belong to the other hospital's case.
      const old = at("w", 9, "JSS Hospital");
      const again = at("w", 2, "KMCH");
      expect(mayOpenCase(old, [old, again], area)).toBe(false);
      const sameArea = at("w", 2, "JSS Hospital");
      expect(mayOpenCase(old, [old, sameArea], area)).toBe(true);
    });

    it("refuses a screening the list would never show: voided, not completed, or not a referral", () => {
      expect(mayOpenCase(at("w", 3, "JSS Hospital", { Voided: true }), [], area)).toBe(false);
      expect(mayOpenCase(at("w", null as unknown as number, "JSS Hospital"), [], area)).toBe(false);
      const notReferred = at("w", 3, "JSS Hospital", {}, { "PS Refer for breast care": "No" });
      expect(mayOpenCase(notReferred, [notReferred], area)).toBe(false);
    });
  });

  it("drops a remembered hospital that is no longer in the list", () => {
    expect(keptHospital("JSS Hospital", ["JSS Hospital", "KMCH"])).toBe("JSS Hospital");
    expect(keptHospital("Closed Hospital", ["JSS Hospital"])).toBeNull();
    expect(keptHospital(null, [])).toBeNull();
  });

  it("splits open from completed, and counts open cases for the module's badge", () => {
    expect(inTab(mine, "open").map((c) => c.subjectUuid)).toEqual(["w1"]);
    expect(inTab(mine, "completed").map((c) => c.subjectUuid)).toEqual(["w2"]);
    expect(openCount(mine)).toBe(1);
    expect(openCount(cases)).toBe(3);
  });

  it("counts and filters by one tile at a time", () => {
    const open = inTab(cases, "open");
    expect(tileCount(open, "assessment")).toBe(3);
    expect(tileCount(open, "imaging")).toBe(3);
    expect(tileCount(open, "biopsy")).toBe(0);
    expect(tileCount(open, "clinician")).toBe(3);
    expect(tileCount(open, "drafts")).toBe(1);
    expect(tileCount(open, "high")).toBe(1);
    expect(filterCases(open, "drafts", "").map((c) => c.subjectUuid)).toEqual(["w1"]);
    expect(filterCases(open, null, "")).toHaveLength(3);
  });

  it("searches by Case ID, ignoring case", () => {
    expect(filterCases(cases, null, "p4003").map((c) => c.subjectUuid)).toEqual(["w3"]);
    expect(filterCases(cases, "high", "p4003")).toEqual([]);
    expect(filterCases(cases, null, "bcs001")).toHaveLength(4);
  });

  describe("the line under the tiles", () => {
    const all = { tab: "open", tile: null, hospital: "", search: "" } as const;

    it("asks for a tile while nothing narrows the list", () => {
      expect(listLine(all, 30, 30)).toBe("Select a tile to filter the list.");
      expect(listLine({ ...all, search: "  " }, 30, 30)).toBe("Select a tile to filter the list.");
    });

    it("says what the chosen tile counts", () => {
      expect(listLine({ ...all, tile: "biopsy" }, 1, 30)).toBe(
        "Showing 1 of 30 open cases · Biopsy pending: a biopsy is advised or done, and no result is recorded",
      );
    });

    it("names the hospital and the search that narrow it", () => {
      expect(listLine({ ...all, hospital: "KMCH", search: "p291 " }, 0, 12)).toBe("Showing 0 of 12 open cases at KMCH · Case ID contains “p291”");
      expect(listLine({ tab: "completed", tile: "high", hospital: "", search: "" }, 2, 9)).toMatch(/^Showing 2 of 9 completed cases · High risk \(AI\): /);
    });

    it("has a meaning for every tile", () => {
      for (const t of [...TILES.open, ...TILES.completed]) expect(t.means.length).toBeGreaterThan(10);
    });
  });

  describe("an empty list", () => {
    const view = { tab: "open", tile: null, hospital: "", search: "" } as const;

    // 22 Dec 2026: the tile read 1 over an empty list, because of a search typed earlier.
    it("names the search, and says where it would find the case", () => {
      // w1 is open and has no biopsy pending; w2 is completed, at JSS Hospital; w3 is at KMCH.
      expect(emptyList(cases, { ...view, tile: "biopsy", search: "p4001" })).toEqual({
        text: "No case under Biopsy pending matches Case ID “p4001”.",
        found: "It matches 1 case under All open cases.",
      });
      expect(emptyList(cases, { ...view, search: "P4002" })).toEqual({
        text: "No case under Open cases matches Case ID “P4002”.",
        found: "It matches 1 case under Completed cases.",
      });
      expect(emptyList(cases, { ...view, hospital: "JSS Hospital", search: "p4003" })).toEqual({
        text: "No case under Open cases at JSS Hospital matches Case ID “p4003”.",
        found: "It matches 1 case at another hospital.",
      });
      expect(emptyList(inTab(cases, "open"), { ...view, tab: "completed", search: "bcs001" }).found).toBe("It matches 3 cases under Open cases.");
    });

    it("says so when the search finds nothing anywhere", () => {
      expect(emptyList(cases, { ...view, tile: "biopsy", search: "p9999" })).toEqual({ text: "No case matches Case ID “p9999”.", found: null });
    });

    it("names the tile when nothing is under it", () => {
      expect(emptyList(cases, { ...view, tile: "biopsy" })).toEqual({ text: "No case is under Biopsy pending.", found: null });
      expect(emptyList(cases, { ...view, tile: "biopsy", hospital: "KMCH" }).text).toBe("No case is under Biopsy pending at KMCH.");
    });

    it("says that a tab has no cases yet", () => {
      expect(emptyList(cases, view).text).toBe("No open case.");
      expect(emptyList(cases, { ...view, hospital: "KMCH" }).text).toBe("No open case at this hospital.");
      expect(emptyList(cases, { ...view, tab: "completed" }).text).toBe("No case has been marked complete yet.");
      expect(emptyList(cases, { ...view, tab: "completed", hospital: "KMCH" }).text).toBe("No case at this hospital has been marked complete yet.");
    });
  });
});
