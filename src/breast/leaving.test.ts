import { describe, expect, it } from "vitest";
import riskJson from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import screeningJson from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import imagingJson from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import type { Answers } from "@/forms/engine/answers";
import { allElements, parseForm, type ElementDef, type FormDef } from "@/forms/engine/formDef";
import { evaluate } from "@/forms/engine/formState";
import type { Subject, VisitDraft } from "@/forms/engine/ruleRunner";
import { leavingOf, unsentResults } from "./leaving";

const [imaging, risk, screening] = [imagingJson, riskJson, screeningJson].map((json) => parseForm(json));
const el = (form: FormDef, name: string): ElementDef => allElements(form).find((e) => e.concept.name === name)!;
const coded = (form: FormDef, name: string, answer: string): Answers => ({
  [el(form, name).concept.uuid]: el(form, name).concept.answers.find((a) => a.name === answer)!.uuid,
});
const at: VisitDraft = { uuid: "visit", encounterType: "any", encounterDateTime: new Date("2026-12-04T06:00:00Z") };
/** The woman as the forms see her, screened with these answers. */
const screened = (answers: Answers = {}): Subject => ({
  uuid: "woman",
  gender: "Female",
  dateOfBirth: "1980-01-01",
  earlier: [
    {
      uuid: "screening",
      encounterType: "Breast Cancer Screening",
      encounterDateTime: "2026-12-01T06:00:00Z",
      cancelDateTime: null,
      answers,
      concepts: allElements(screening).map((e) => e.concept),
    },
  ],
});
const none = () => false;

// 22 Dec 2026: one wrong tap on "Imaging performed" took results and files off a case, and nothing said so.
describe("results an answer on the form hides", () => {
  const files = { [el(imaging, "PS Left CC mammogram DICOM").concept.uuid]: ["https://b/1.dcm", "https://b/2.dcm"] };
  const mammogram = { ...coded(imaging, "PS Mammogram BI-RADS", "BI-RADS 4"), ...coded(imaging, "PS Breast density", "B · scattered fibroglandular"), ...files };
  const view = (answers: Answers) => evaluate(imaging, answers, screened(), at);
  const done = (what: string) => coded(imaging, "PS Imaging performed", what);
  const label = (name: string) => el(imaging, name).name;

  it("are named with their values, whether Avni has them or they were added since the form was opened", () => {
    const now = view({ ...done("Ultrasound"), ...mammogram, ...coded(imaging, "PS Ultrasound BI-RADS", "BI-RADS 2") });
    const expected = {
      kind: "results",
      answers: [
        { label: label("PS Mammogram BI-RADS"), text: "BI-RADS 4" },
        { label: label("PS Breast density"), text: "B · scattered fibroglandular" },
        { label: label("PS Left CC mammogram DICOM"), text: "2 files" },
      ],
    };
    expect(leavingOf(imaging, now, view({ ...done("Mammogram"), ...mammogram }), none)).toEqual(expected);
    expect(leavingOf(imaging, now, null, none)).toEqual(expected);
  });

  it("include a biopsy result under a status that was changed back", () => {
    const now = view({ ...coded(imaging, "PS Biopsy status", "Done – result awaited"), ...coded(imaging, "PS Biopsy result", "Benign") });
    expect(leavingOf(imaging, now, null, none)?.answers).toEqual([{ label: label("PS Biopsy result"), text: "Benign" }]);
  });

  it("are none while every result is on the form, or when the clinician cleared one there", () => {
    const saved = view({ ...done("Mammogram"), ...mammogram });
    expect(leavingOf(imaging, saved, saved, none)).toBeNull();
    const cleared = view({ ...done("Mammogram"), ...coded(imaging, "PS Mammogram BI-RADS", "BI-RADS 4") });
    expect(leavingOf(imaging, cleared, saved, none)).toBeNull();
  });

  it("are held by this browser alone until Avni has the same value", () => {
    const hidden = view({ ...done("Ultrasound"), ...files });
    expect(unsentResults(imaging, hidden, null)).toBe(true);
    expect(unsentResults(imaging, hidden, view({ ...done("Mammogram"), ...files }))).toBe(false);
    expect(unsentResults(imaging, hidden, view({ ...done("Mammogram"), [Object.keys(files)[0]]: ["https://b/1.dcm"] }))).toBe(true);
    // On the form it counts like any other answer.
    expect(unsentResults(imaging, view({ ...done("Mammogram"), ...files }), null)).toBe(false);
  });
});

// 22 Dec 2026: a health worker's correction to the screening closed questions the clinician had answered, and the next Update deleted the answers.
describe("answers the screening no longer asks for", () => {
  const relatives = el(risk, "PS Relatives vital status");
  const field = (name: string) => el(risk, name).concept;
  const saved: Answers = {
    [relatives.concept.uuid]: [
      { [field("PS Relative alive").uuid]: field("PS Relative alive").answers.find((a) => a.name === "Yes")!.uuid },
      {
        [field("PS Relative alive").uuid]: field("PS Relative alive").answers.find((a) => a.name === "No")!.uuid,
        [field("PS Relative age at death years").uuid]: 61,
      },
    ],
    [field("PS Age at PCOS diagnosis years").uuid]: 24,
    ...coded(risk, "PS Thyroid disease", "Yes"),
    ...coded(risk, "PS Thyroid medication", "Yes"),
  };
  const family = (answer: "Yes" | "No") => screened({ ...coded(screening, "PS Family cancer history", answer), ...coded(screening, "PS PCOS diagnosed", answer) });

  it("are named, a group's records in full", () => {
    const now = evaluate(risk, saved, family("No"), at);
    expect(leavingOf(risk, now, now, none)).toEqual({
      kind: "closed",
      answers: expect.arrayContaining([
        { label: relatives.name, text: "Yes; No, 61" },
        { label: el(risk, "PS Age at PCOS diagnosis years").name, text: expect.stringMatching(/^24/) },
      ]),
    });
    expect(leavingOf(risk, now, now, none)!.answers).toHaveLength(2);
  });

  it("are none when the screening still asks for them, or for a form never saved", () => {
    const now = evaluate(risk, saved, family("Yes"), at);
    expect(leavingOf(risk, now, now, none)).toBeNull();
    expect(leavingOf(risk, evaluate(risk, saved, family("No"), at), null, none)).toBeNull();
  });

  it("do not include what the clinician's own change closed", () => {
    const opened = evaluate(risk, saved, family("Yes"), at);
    const now = evaluate(risk, { ...opened.kept, ...coded(risk, "PS Thyroid disease", "No") }, family("Yes"), at);
    expect(now.answers[field("PS Thyroid medication").uuid]).toBeUndefined();
    expect(leavingOf(risk, now, opened, none)).toBeNull();
  });

  it("do not include one the save leaves as Avni has it", () => {
    const now = evaluate(risk, saved, family("No"), at);
    const but = leavingOf(risk, now, now, (e) => e.uuid === relatives.uuid)!;
    expect(but.answers.map((a) => a.label)).toEqual([el(risk, "PS Age at PCOS diagnosis years").name]);
  });
});
