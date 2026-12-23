import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import type { CatchmentLocationNode } from "@/api/impl";
import {
  TILES,
  atHospital,
  buildBreastCases,
  earlierLine,
  emptyList,
  filterCases,
  formVisitFor,
  hospitalsIn,
  imagingWords,
  inFacilities,
  inTab,
  keptHospital,
  mayOpenCase,
  nextText,
  unsentNote,
  openCount,
  referredInArea,
  tileCount,
  type BreastCase,
  type EarlierCase,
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
const NOW = Date.UTC(2026, 10, 23);
/** Copies of forms kept in this browser: each mark with the saved version it was begun from, or null for a form never saved. Last changed that many `minutes` ago. */
const copies = (marks: Record<string, string | null>, minutes = 0): Map<string, Draft> =>
  new Map(Object.entries(marks).map(([mark, basedOn]) => [mark, { answers: { a: 1 }, savedAt: new Date(NOW - minutes * 60_000).toISOString(), basedOn }]));
const none = copies({});
const build = (
  s: EncounterApiResponse[],
  r: EncounterApiResponse[] = [],
  c: EncounterApiResponse[] = [],
  drafts = none,
  imaging: EncounterApiResponse[] = [],
  asides?: ReadonlySet<string>,
) => buildBreastCases(s, r, c, drafts, imaging, asides, NOW);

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
        diagnosisToCheck: false,
        unsent: [],
        earlier: [],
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

    it("are not said of a form that shows as a draft anyway", () => {
      expect(build([s], [], [], copies({ [`${s.ID}|assessment`]: null }))[0]).toMatchObject({ assessment: "draft", unsent: [] });
    });

    // SF004: the mark went when a colleague saved the form, as if the changes had gone in.
    it("stay marked once somebody has saved the form again, a form in progress too: they never reached Avni", () => {
      expect(caseWith("t0")[0].unsent).toEqual(["assessment"]);
      const theirs = visit("Breast Cancer Risk Assessment", "w1", 2, { "PS Assessment form status": "Draft" }, { audit: { "Last modified at": "t1" } });
      const [c] = build([s], [theirs], [], copies({ [`${s.ID}|assessment`]: null }));
      expect([c.assessment, c.unsent]).toEqual(["draft", ["assessment"]]);
    });

    it("stay marked while they are set aside in the case, until they are put back or dismissed there", () => {
      const cases = build([s], [saved], [], copies({}), [], new Set([`${s.ID}|assessment`, `${s.ID}|clinician`]));
      expect(cases[0].unsent).toEqual(["assessment", "clinician"]);
      expect(tileCount(cases, "drafts")).toBe(1);
    });

    it("are not a draft of a form that is gone, but stay marked", () => {
      const cases = build([s], [], [], copies({ [`${s.ID}|assessment`]: "t1" }));
      expect([cases[0].assessment, cases[0].unsent]).toEqual(["not_started", ["assessment"]]);
    });
  });

  // Found in a test on 23 Dec 2026: answers typed while the line was down were only in this browser from then on, since the
  // case had been opened once more before it came back. The list showed the draft as ever.
  it("marks the changes to a draft, too, once they have waited in this browser for longer than an automatic save takes", () => {
    const s = screening("w1", 10);
    const draft = visit("Breast Cancer Risk Assessment", "w1", 2, { "PS Assessment form status": "Draft" }, { audit: { "Last modified at": "t1" } });
    const unsent = (saved: EncounterApiResponse[], marks: Record<string, string | null>, minutes: number) => build([s], saved, [], copies(marks, minutes))[0].unsent;
    expect([1, 3].map((minutes) => unsent([draft], { [`${s.ID}|assessment`]: "t1" }, minutes))).toEqual([[], ["assessment"]]);
    expect([1, 3].map((minutes) => unsent([], { [`${s.ID}|imaging`]: null }, minutes))).toEqual([[], ["imaging"]]);
    expect(unsent([], { [`${s.ID}|clinician`]: null }, 3)).toEqual([]); // it goes to Avni only when it is submitted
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
    expect(one({ ...mammogram, "PS Imaging form status": "Draft" }).imaging).toBe("draft");
    expect(one({ ...mammogram, "PS Imaging form status": "Submitted" }).imaging).toBe("submitted");
    expect(one(mammogram).imaging).toBe("submitted");
  });

  const words = (c: BreastCase) => {
    const { pills, waits } = imagingWords(c.imaging, c.biopsyWait);
    return [...pills.map((p) => p.label), ...(waits ? [waits] : [])];
  };

  // BP014: the column gave one fact. An unfinished form with a biopsy awaited read "Biopsy pending" and was not under Imaging pending.
  it("says both facts of an unfinished form with a biopsy pending, and counts it under both tiles", () => {
    const awaited = { "PS Biopsy status": "Done – result awaited" };
    const draft = one({ ...mammogram, ...awaited, "PS Imaging form status": "Draft" });
    const missing = one({ "PS Imaging performed": "Mammogram", ...awaited });
    expect([draft, missing].map(words)).toEqual([
      ["Draft", "Biopsy pending", "result awaited"],
      ["Results pending", "Biopsy pending", "result awaited"],
    ]);
    expect([tileCount([draft, missing], "imaging"), tileCount([draft, missing], "biopsy")]).toEqual([2, 2]);
    const submitted = one({ ...mammogram, ...awaited });
    expect(words(submitted)).toEqual(["Biopsy pending", "result awaited"]);
    expect([tileCount([submitted], "imaging"), tileCount([submitted], "biopsy")]).toEqual([0, 1]);
    expect([one(null), one({ "PS Imaging performed": "Mammogram" }), one({ ...mammogram, "PS Imaging form status": "Draft" }), one(mammogram)].map(words)).toEqual([
      ["Not started"],
      ["Results pending"],
      ["Draft"],
      ["Submitted"],
    ]);
  });

  // 23 Dec 2026: one pill said both facts, 38 letters long, and pushed Review off a screen 1,366 pixels wide.
  it("puts no label in the imaging column longer than the ones it has always had", () => {
    const states = ["not_started", "results_pending", "draft", "submitted"] as const;
    const plain = states.flatMap((s) => imagingWords(s, null).pills.map((p) => p.label));
    const waits = ["to_be_done", "result_awaited", "result_to_enter", "advised_in_review"] as const;
    const withBiopsy = states.flatMap((s) => waits.flatMap((w) => imagingWords(s, w).pills.map((p) => p.label)));
    const longest = Math.max(...plain.map((l) => l.length));
    expect(withBiopsy.filter((l) => l.length > longest)).toEqual([]);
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
    expect(words(advised)).toEqual(["Biopsy pending", "to be done"]);
    expect(advised.nextPending?.label).toBe("Biopsy result");

    const settled = one({ ...mammogram, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" }, suspicious);
    expect(tileCount([settled], "biopsy")).toBe(0);
    expect(settled.nextPending).toBeNull();
  });

  // 22 Dec 2026: such a case read "ready to mark complete", also when the diagnosis asked for another biopsy.
  it("asks to check the final diagnosis while it still advises a biopsy that has a result", () => {
    const suspicious = { "PS Clinician form status": "Submitted", "PS Final diagnosis": "Suspicious – biopsy advised" };
    const result = { ...mammogram, "PS Biopsy status": "Result available", "PS Biopsy result": "Malignant" };
    expect(nextText(one(result, suspicious))).toBe("Biopsy result in · check the final diagnosis");
    expect(nextText(one(result, { ...suspicious, "PS Final diagnosis": "Cancer confirmed" }))).toBe("Nothing pending · ready to mark complete");
    expect(nextText(one(result, { ...suspicious, "PS Case status": "Completed" }))).toBe("Completed");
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
    expect(nextText({ ...one(mammogram, {}), unsent: ["imaging"] })).toBe("Unsent changes");
    expect(nextText({ ...one(null), unsent: ["assessment"] })).toBe("Imaging results");
  });

  // 24 Dec 2026: the mark told to submit the form, also where a colleague's save had kept the answers out, and on a phone's card it named no form.
  it("says which form the mark is about, and what brings its changes into Avni", () => {
    const how = "answers that were not saved are listed at the top. The others are sent by themselves, or when you press Submit or Update.";
    expect(unsentNote(["imaging"])).toBe(`Imaging & reports was changed in this browser, and not all of it is in Avni. Open that form: ${how}`);
    expect(unsentNote(["assessment", "imaging"])).toBe(`Detailed assessment and Imaging & reports were changed in this browser, and not all of it is in Avni. Open each of them: ${how}`);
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
  const next = screening("w1", 10);

  it("goes by the screening the form names, whatever the dates: a corrected screening date loses no form", () => {
    const before = form(25, `breast-imaging-${s.ID}`);
    expect(formVisitFor(s, [before], [s])).toBe(before);
    const afterNext = form(5, `breast-imaging-${s.ID}`);
    expect(formVisitFor(s, [afterNext], [s, next])).toBe(afterNext);
    expect(formVisitFor(next, [afterNext], [s, next])).toBeNull();
  });

  describe("a draft that was discarded (discard.ts)", () => {
    const discarded = (since: Record<string, unknown> = {}) =>
      form(15, "discarded-imaging-1", { observations: { "Encounter ID": "P4001BIR001", "PS Imaging form status": "Draft", ...since } });

    it("is no case's form, whatever its date", () => {
      for (const v of [discarded(), discarded({ "PS Mammogram BI-RADS": null })]) expect(formVisitFor(s, [v], [s])).toBeNull();
    });

    // 23 Dec 2026: the phone, and a page of the release before, show it as an empty draft. Filled in there, it was saved
    // and then shown nowhere: a BI-RADS 5 and its biopsy were out of sight.
    it("is her form again once somebody has filled it in", () => {
      const results = { "PS Imaging performed": "Mammogram", "PS Breast density": "B", "PS Mammogram BI-RADS": "BI-RADS 5", "PS Biopsy status": "Advised – not yet done" };
      for (const [status, imaging] of [["Draft", "draft"], ["Submitted", "submitted"]]) {
        const filled = discarded({ ...results, "PS Imaging form status": status });
        expect(formVisitFor(s, [filled], [s])).toBe(filled);
        expect(build([s], [], [], none, [filled])[0]).toMatchObject({ imaging, biopsyWait: "to_be_done" });
      }
    });
  });

  it("knows the longer reference of a visit that was booked first", () => {
    const review = form(15, `breast-clinician-${s.ID}-visit-1`);
    expect(formVisitFor(s, [review], [s])).toBe(review);
  });

  it("never takes a form that names another case of hers", () => {
    const alike = { ...next, ID: `${s.ID}9` };
    expect(formVisitFor(s, [form(15, `breast-imaging-${next.ID}`), form(14, `breast-clinician-${next.ID}-visit-1`)], [s, next])).toBeNull();
    expect(formVisitFor(s, [form(15, `breast-imaging-${alike.ID}`)], [s, alike])).toBeNull();
  });

  // 22 Dec 2026: she was screened twice by mistake; once the second screening was deleted, every form filled for it vanished.
  it("takes a form whose own screening was deleted, or no longer refers her, by its date", () => {
    const ofNext = form(5, `breast-imaging-${next.ID}`);
    const notReferred = { ...next, observations: referred({ "PS Refer for breast care": "No" }) };
    for (const screenings of [[s], [s, { ...next, Voided: true }], [s, notReferred]]) expect(formVisitFor(s, [ofNext], screenings)).toBe(ofNext);
    expect(formVisitFor(s, [form(25, "breast-imaging-gone")], [s])).toBeNull();
    expect(formVisitFor(s, [form(5, "breast-imaging-gone")], [s, next])).toBeNull();
  });

  // 23 Dec 2026: a form touched for 20 seconds is in Avni as a draft. One begun for a second screening made by mistake
  // hid the finished form, with its pending biopsy, once that screening was deleted.
  describe("with a draft beside a finished form, or two drafts", () => {
    const saved = (status: string) => ({ observations: { "PS Imaging form status": status } });
    const own = `breast-imaging-${s.ID}`;

    it("takes the finished one, whatever their dates and whichever screening they name", () => {
      const pairs = [
        [form(17, own, saved("Submitted")), form(14, "breast-imaging-gone", saved("Draft"))],
        [form(14, "breast-imaging-gone", saved("Submitted")), form(12, own, saved("Draft"))],
        [form(17, own), form(14, null, saved("Draft"))], // saved before forms kept a status
      ];
      for (const [finished, draft] of pairs) {
        expect(formVisitFor(s, [finished, draft], [s])).toBe(finished);
        expect(formVisitFor(s, [draft, finished], [s])).toBe(finished);
      }
    });

    it("takes the draft that names the screening, before a later one of a screening that is gone", () => {
      const [mine, stray] = [form(17, own, saved("Draft")), form(14, "breast-imaging-gone", saved("Draft"))];
      expect(formVisitFor(s, [mine, stray], [s])).toBe(mine);
      expect(formVisitFor(s, [stray, mine], [s])).toBe(mine);
    });

    // 23 Dec 2026: that draft won however little was on it, and a BI-RADS 5 with a biopsy advised, filled in for a
    // screening that was deleted since, was on no list and on no page.
    describe("both of Imaging & reports", () => {
      const imaging = (reference: string, answers: Record<string, unknown>, savedOn = "20", status = "Draft") =>
        form(reference === own ? 17 : 14, reference, {
          observations: { ...answers, "PS Imaging form status": status },
          audit: { "Last modified at": `2026-11-${savedOn}T09:00:00.000Z` },
        });
      const gone = "breast-imaging-gone";
      const begun = { "PS Imaging performed": "Mammogram" };
      const birads = (n: number) => ({ ...begun, "PS Mammogram BI-RADS": `BI-RADS ${n}`, "PS Breast density": "B · scattered fibroglandular" });
      const advised = (n: number) => ({ ...birads(n), "PS Biopsy status": "Advised – not yet done" });
      const biopsied = (n: number) => ({ ...birads(n), "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" });
      type Saved = [answers: Record<string, unknown>, savedOn: string, status?: string];
      /** Of these two forms the case shows the first, whichever screening each of them names. */
      const expectShown = (first: Saved, second: Saved) => {
        for (const [a, b] of [[own, gone], [gone, own]]) {
          const [shown, other] = [imaging(a, ...first), imaging(b, ...second)];
          expect(formVisitFor(s, [shown, other], [s])).toBe(shown);
          expect(formVisitFor(s, [other, shown], [s])).toBe(shown);
        }
      };
      const statuses = ["Draft", "Submitted"].flatMap((a) => ["Draft", "Submitted"].map((b) => [a, b]));

      it("takes the draft that is further on", () => {
        expectShown([birads(2), "20"], [begun, "22"]);
        expectShown([advised(2), "20"], [begun, "22"]);
        expectShown([biopsied(2), "20"], [birads(2), "22"]);
        expect(tileCount(build([s], [], [], none, [imaging(own, begun), imaging(gone, advised(5))]), "biopsy")).toBe(1);
      });

      // 23 Dec 2026: a finished form hid every draft. A biopsy advised in the draft of a second screening left the list,
      // and every page, when that screening was deleted or no longer referred her.
      it("takes the one that waits for a biopsy, submitted or not", () => {
        for (const [a, b] of statuses) for (const without of [begun, birads(2), birads(5)]) expectShown([advised(2), "20", a], [without, "22", b]);
      });

      // 23 Dec 2026: the last saved of two drafts was taken, and a BI-RADS 5 stood behind a BI-RADS 2 on a case that could be closed.
      it("takes the one with the higher BI-RADS from 3 up, submitted or not", () => {
        for (const [a, b] of statuses) for (const [high, low] of [[3, 2], [5, 2], [5, 4], [6, 5]]) expectShown([birads(high), "20", a], [birads(low), "22", b]);
      });

      it("takes a submitted one before a draft that asks for no more", () => {
        for (const [submitted, draft] of [[birads(4), birads(4)], [birads(5), birads(4)], [birads(1), birads(2)], [advised(2), advised(5)], [begun, birads(2)]]) {
          expectShown([submitted, "20", "Submitted"], [draft, "22", "Draft"]);
        }
      });

      it("lets a biopsy result end the wait on the other one when it was saved after it", () => {
        for (const [a, b] of statuses) {
          expectShown([biopsied(4), "24", a], [advised(4), "22", a]);
          expectShown([advised(4), "22", a], [biopsied(4), "20", b]);
        }
      });

      it("takes the one saved last of two that ask for the same, so that work on one does not bring up the other", () => {
        for (const status of ["Draft", "Submitted"]) {
          expectShown([birads(5), "22", status], [birads(5), "20", status]);
          expectShown([birads(1), "22", status], [birads(2), "20", status]);
          // Saved in the same moment, or with no time to go by: the later visit.
          const [earlier, later] = [imaging(own, birads(1), "20", status), imaging(gone, birads(2), "20", status)];
          for (const both of [[earlier, later], [later, earlier]]) expect(formVisitFor(s, both, [s])).toBe(later);
        }
      });

      it("stays with the one a page has open, whatever is taken off it, until another one is submitted", () => {
        const [open, other] = [imaging(own, begun), imaging(gone, advised(5))];
        expect(formVisitFor(s, [open, other], [s], open.ID)).toBe(open);
        const [before, since] = ["18", "22"].map((on) => imaging(gone, birads(2), on, "Submitted"));
        expect(formVisitFor(s, [open, before], [s], open.ID)).toBe(open);
        expect(formVisitFor(s, [open, since], [s], open.ID)).toBe(since);
        expect(formVisitFor(s, [{ ...open, "External ID": "discarded-1", observations: { "PS Imaging form status": "Draft" } }, other], [s], open.ID)).toBe(other);
        const updated = imaging(own, birads(2), "24", "Submitted");
        expect(formVisitFor(s, [updated, imaging(gone, birads(4), "22", "Submitted")], [s], updated.ID)).toBe(updated);
      });

      it("opens a case marked complete again for a draft that asks for more than its submitted form", () => {
        const review = visit("Breast Clinician Assessment", "w1", 12, { "PS Final diagnosis": "Benign", "PS Case status": "Completed" });
        const rowWith = (draft: Record<string, unknown>) =>
          build([s], [], [review], none, [imaging(own, birads(2), "20", "Submitted"), imaging(gone, draft, "22")])[0];
        expect(rowWith(birads(2))).toMatchObject({ completed: true, imaging: "submitted" });
        for (const draft of [advised(2), birads(5)]) expect(rowWith(draft)).toMatchObject({ completed: false, imaging: "draft" });
        expect(tileCount(inTab([rowWith(advised(2))], "open"), "biopsy")).toBe(1);
      });
    });
  });

  it("takes a form with no such reference by its date, from this screening up to her next referral", () => {
    const [early, own, late] = [form(21), form(15), form(9)];
    expect(formVisitFor(s, [early, own, late], [s, next])).toBe(own);
    expect(formVisitFor(s, [early, own, late], [s])).toBe(late);
    expect(formVisitFor(s, [form(15, "ABC-123")], [s, next])?.["External ID"]).toBe("ABC-123");
  });

  it("takes the newest of several, and no visit that is voided, only booked or another woman's", () => {
    const [older, newer] = [form(15, `breast-imaging-${s.ID}`), form(12)];
    expect(formVisitFor(s, [older, newer], [s, next])).toBe(newer);
    const others = [form(11, null, { Voided: true }), form(11, null, { "Encounter date time": null }), form(11, null, { "Subject ID": "w2" })];
    expect(formVisitFor(s, [older, ...others], [s, next])).toBe(older);
  });
});

describe("a woman screened and referred again", () => {
  const at = (hospital: string) => ({ "PS Breast referral facility": { "Mammography Centre": hospital, District: "Mysuru" } });
  const first = screening("w1", 40, referred({ ...at("JSS Hospital"), "Encounter ID": "P4001BCS001" }));
  const second = screening("w1", 5, referred({ ...at("JSS Hospital"), "Encounter ID": "P4001BCS002" }));
  const results = { "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 4", "PS Breast density": "B · scattered fibroglandular" };
  const awaiting = { ...results, "PS Biopsy status": "Advised – not yet done" };
  const resultIn = { ...results, "PS Biopsy status": "Result available", "PS Biopsy result": "Malignant" };
  const imagingOf = (obs: Record<string, unknown>, daysAgo = 30) => visit("Breast Imaging and Reports", "w1", daysAgo, obs);
  const reviewOf = (obs: Record<string, unknown> = {}, daysAgo = 28) => visit("Breast Clinician Assessment", "w1", daysAgo, obs);
  const assessed = (daysAgo: number) => visit("Breast Cancer Risk Assessment", "w1", daysAgo);
  const caseWith = (imaging: EncounterApiResponse[], reviews: EncounterApiResponse[] = [], assessments: EncounterApiResponse[] = []) =>
    build([first, second], assessments, reviews, none, imaging);
  const needs = (...forms: Parameters<typeof caseWith>) => caseWith(...forms)[0].earlier.map((e) => e.needs);
  /** The newer case with every form submitted and marked complete, beside these forms of the earlier one. */
  const newerDone = (imaging: EncounterApiResponse[], reviews: EncounterApiResponse[] = []) =>
    caseWith([...imaging, imagingOf({ "PS Imaging performed": "Not performed" }, 2)], [...reviews, reviewOf({ "PS Case status": "Completed" }, 1)], [assessed(3)]);
  const node = (uuid: string, name: string, type: string, parentUuid: string | null) => ({ uuid, name, type, parentUuid });
  const area = [node("d", "Mysuru", "District", null), node("m", "JSS Hospital", "Mammography Centre", "d")];

  it("keeps one row, from the newest screening, which says that the earlier case waits for a biopsy", () => {
    const cases = caseWith([imagingOf(awaiting)]);
    expect(cases.map((c) => c.caseId)).toEqual(["P4001BCS002"]);
    expect(cases[0].earlier).toEqual([
      {
        screeningUuid: first.ID,
        caseId: "P4001BCS001",
        needs: "to_be_done",
        hospital: "JSS Hospital",
        facilityPath: { "Mammography Centre": "JSS Hospital", District: "Mysuru" },
      },
    ]);
    expect(cases[0].imaging).toBe("not_started");
    expect(tileCount(cases, "biopsy")).toBe(1);
  });

  // 22 Dec 2026: the earlier case left every list the moment its biopsy result was typed in, malignant or not.
  it("names the earlier case with a biopsy result until it is reviewed and marked complete", () => {
    expect(needs([imagingOf(resultIn)])).toEqual(["result_to_review"]);
    expect(needs([imagingOf(resultIn)], [reviewOf({ "PS Clinician form status": "Draft" })])).toEqual(["result_to_review"]);
    expect(needs([imagingOf(resultIn)], [reviewOf()])).toEqual(["to_close"]);
    expect(needs([imagingOf(resultIn)], [reviewOf({ "PS Case status": "Completed" })])).toEqual([]);
  });

  it("names an earlier case whose imaging results no clinician has reviewed", () => {
    expect(needs([imagingOf(results)])).toEqual(["imaging_to_review"]);
    expect(needs([imagingOf(results)], [reviewOf()])).toEqual([]);
    expect(needs([imagingOf({ "PS Imaging performed": "Mammogram" })])).toEqual([]);
    expect(needs([imagingOf({ "PS Imaging performed": "Not performed" })])).toEqual([]);
  });

  // 23 Dec 2026: a BI-RADS 5 with the ultrasound still to come was on no list after a new referral.
  it("names an earlier case with only some of its imaging results in, until a clinician has reviewed it", () => {
    const some = { ...results, "PS Imaging performed": "Mammogram and ultrasound", "PS Imaging form status": "Draft" };
    expect(needs([imagingOf(some)])).toEqual(["imaging_to_finish"]);
    expect(needs([imagingOf({ "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": "BI-RADS 5" })])).toEqual(["imaging_to_finish"]);
    expect(needs([imagingOf({ ...some, "PS Mammogram BI-RADS": null, "PS Ultrasound BI-RADS": "BI-RADS 4" })])).toEqual(["imaging_to_finish"]);
    expect(needs([imagingOf(some)], [reviewOf()])).toEqual([]);
    expect(needs([imagingOf({ "PS Imaging performed": "Mammogram and ultrasound" })])).toEqual([]);
  });

  // 23 Dec 2026: a result corrected after completion opens the case again, and a new referral then took it out of sight.
  it("names an earlier case that was marked complete and opened again, until it is marked complete again", () => {
    const review = { "PS Final diagnosis": "Benign", "PS Case completed on": "2026-10-28T05:00:00.000Z" };
    expect(needs([imagingOf(results)], [reviewOf({ ...review, "PS Case status": "Open" })])).toEqual(["reopened"]);
    expect(needs([imagingOf(results)], [reviewOf({ ...review, "PS Case status": "Completed" })])).toEqual([]);
    // Opened again by a recall: she has come back since, and the newer case is where that goes on.
    const recall = { ...review, "PS Final diagnosis": "Incomplete – recall advised", "PS Case status": "Open" };
    expect(needs([imagingOf(results)], [reviewOf(recall)])).toEqual([]);
  });

  it("does not name an earlier case that needs nobody: the newer one carries on from it", () => {
    expect(needs([])).toEqual([]);
    expect(needs([], [], [assessed(30)])).toEqual([]);
    expect(needs([imagingOf(results)], [reviewOf({ "PS Final diagnosis": "Incomplete – recall advised" })])).toEqual([]);
    expect(build([second], [], [], none, [imagingOf(awaiting)])[0].earlier).toEqual([]);
  });

  it("names every earlier case that needs somebody, the newest first", () => {
    const third = screening("w1", 1, referred({ "Encounter ID": "P4001BCS003" }));
    const [c] = build([first, second, third], [], [], none, [imagingOf(resultIn), imagingOf(awaiting, 3)]);
    expect(c.caseId).toBe("P4001BCS003");
    expect(c.earlier.map((e) => [e.caseId, e.needs])).toEqual([
      ["P4001BCS002", "to_be_done"],
      ["P4001BCS001", "result_to_review"],
    ]);
  });

  it("reads each case's own forms: a biopsy of the newer case is not the earlier one's", () => {
    const [c] = caseWith([imagingOf(resultIn), imagingOf(awaiting, 2)], [reviewOf({ "PS Case status": "Completed" })]);
    expect(c.biopsyWait).toBe("to_be_done");
    expect(c.earlier).toEqual([]);
  });

  it("counts an earlier case under the tile of what it needs", () => {
    const under = (cases: ReturnType<typeof build>) => TILES.open.map((t) => t.key).filter((tile) => tileCount(cases, tile) > 0);
    expect(under(newerDone([imagingOf(awaiting)]))).toEqual(["biopsy"]);
    expect(under(newerDone([imagingOf(resultIn)]))).toEqual(["clinician"]);
    expect(under(newerDone([imagingOf(results)]))).toEqual(["clinician"]);
    expect(under(newerDone([imagingOf(resultIn)], [reviewOf()]))).toEqual([]);
    expect(under(newerDone([imagingOf({ ...results, "PS Breast density": null })]))).toEqual(["imaging"]);
    expect(under(newerDone([imagingOf(results)], [reviewOf({ "PS Case completed on": "2026-10-28T05:00:00.000Z" })]))).toEqual([]);
  });

  it("stays under Open cases until every earlier case is settled, even when the newer case is complete", () => {
    const waiting = newerDone([imagingOf(awaiting)]);
    expect(waiting[0].completed).toBe(true);
    for (const open of [waiting, newerDone([imagingOf(resultIn)]), newerDone([imagingOf(resultIn)], [reviewOf()])]) {
      expect(inTab(open, "open")).toHaveLength(1);
      expect(inTab(open, "completed")).toHaveLength(0);
    }
    const over = newerDone([imagingOf(resultIn)], [reviewOf({ "PS Case status": "Completed" })]);
    expect(inTab(over, "completed")).toHaveLength(1);
    expect(nextText(over[0])).toBe("Completed");
  });

  it("says in Next pending what the earlier case needs, once the newer one needs nothing", () => {
    expect(nextText(newerDone([imagingOf(awaiting)])[0])).toBe("Earlier case: biopsy result");
    expect(nextText(newerDone([imagingOf(resultIn)])[0])).toBe("Earlier case: clinician review");
    expect(nextText(newerDone([imagingOf(resultIn)], [reviewOf()])[0])).toBe("Earlier case: check and mark complete");
    expect(nextText(newerDone([imagingOf({ ...results, "PS Breast density": null })])[0])).toBe("Earlier case: imaging results");
    expect(nextText(caseWith([imagingOf(awaiting)])[0])).toBe("Detailed assessment");
  });

  it("says on the row which earlier case it is, and where when that is another hospital", () => {
    const line = (needs: EarlierCase["needs"], over: Partial<EarlierCase> = {}) =>
      earlierLine({ screeningUuid: "s", caseId: "P4001BCS001", needs, hospital: "JSS Hospital", facilityPath: null, ...over }, "JSS Hospital");
    expect(line("result_awaited")).toBe("Earlier case P4001BCS001: biopsy result awaited");
    expect(line("advised_in_review")).toBe("Earlier case P4001BCS001: biopsy to be done");
    expect(line("result_to_enter", { hospital: "KMCH" })).toBe("Earlier case P4001BCS001 at KMCH: biopsy result not entered");
    expect(line("result_to_review")).toBe("Earlier case P4001BCS001: biopsy result not reviewed");
    expect(line("imaging_to_review", { caseId: null })).toBe("Earlier case: imaging results not reviewed");
    expect(line("to_close")).toBe("Earlier case P4001BCS001: biopsy result in, not marked complete");
    expect(line("imaging_to_finish")).toBe("Earlier case P4001BCS001: imaging results not all in");
    expect(line("reopened")).toBe("Earlier case P4001BCS001: opened again, final diagnosis to check");
  });

  it("does not name an earlier case referred outside the user's area, and still names an older one inside it", () => {
    const elsewhere = screening("w1", 20, referred({ ...at("KMCH"), "Encounter ID": "P4001BCS009" }));
    const cases = build([first, elsewhere, second], [], [], none, [imagingOf(awaiting), imagingOf(awaiting, 10)]);
    expect(cases[0].earlier.map((e) => e.caseId)).toEqual(["P4001BCS009", "P4001BCS001"]);
    expect(inFacilities(cases, area)[0].earlier.map((e) => e.caseId)).toEqual(["P4001BCS001"]);
  });

  // 22 Dec 2026: the hospital chosen on the list hid a biopsy pending on her earlier case there.
  describe("whose newer case is at another hospital", () => {
    const moved = screening("w1", 5, referred({ ...at("KMCH"), "Encounter ID": "P4001BCS002" }));
    const cases = build([first, moved], [], [], none, [imagingOf(awaiting)]);

    it("is found at both hospitals", () => {
      expect(hospitalsIn(cases)).toEqual(["JSS Hospital", "KMCH"]);
      expect(atHospital(cases, "JSS Hospital")).toHaveLength(1);
      expect(atHospital(cases, "KMCH")).toHaveLength(1);
      expect(atHospital(cases, "Another")).toHaveLength(0);
      expect(atHospital(cases, "")).toHaveLength(1);
    });

    it("counts at each hospital for the work that is there", () => {
      const counts = (hospital: string) => (["assessment", "biopsy"] as const).map((tile) => tileCount(cases, tile, hospital));
      expect(counts("JSS Hospital")).toEqual([0, 1]);
      expect(counts("KMCH")).toEqual([1, 0]);
      expect(counts("")).toEqual([1, 1]);
      expect(filterCases(cases, "biopsy", "", "JSS Hospital")).toHaveLength(1);
      expect(filterCases(cases, "biopsy", "", "KMCH")).toHaveLength(0);
    });
  });

  // 22 Dec 2026: the Case ID a hospital holds for the biopsy is the earlier one, and the search did not know it.
  it("is found by the Case ID of an earlier case that needs somebody", () => {
    const cases = caseWith([imagingOf(awaiting)]);
    expect(filterCases(cases, null, "p4001bcs001")).toHaveLength(1);
    expect(filterCases(cases, null, "p4001bcs009")).toHaveLength(0);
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
      expect(emptyList(cases, { ...view, tile: "biopsy", search: "p9999" })).toEqual({ text: "No case on your list matches Case ID “p9999”.", found: null });
    });

    it("names the tile when nothing is under it", () => {
      expect(emptyList(cases, { ...view, tile: "biopsy" })).toEqual({ text: "No case is under Biopsy pending.", found: null });
      expect(emptyList(cases, { ...view, tile: "biopsy", hospital: "KMCH" }).text).toBe("No case is under Biopsy pending at KMCH.");
    });

    it("says that a tab has no cases, and not that none was ever marked complete: one may have been opened again", () => {
      expect(emptyList(cases, view).text).toBe("No open case.");
      expect(emptyList(cases, { ...view, hospital: "KMCH" }).text).toBe("No open case at this hospital.");
      expect(emptyList(cases, { ...view, tab: "completed" }).text).toBe("No completed case.");
      expect(emptyList(cases, { ...view, tab: "completed", hospital: "KMCH" }).text).toBe("No completed case at this hospital.");
    });
  });
});
