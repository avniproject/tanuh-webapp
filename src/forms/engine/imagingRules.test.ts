import { describe, expect, it } from "vitest";
import imagingJson from "./__fixtures__/breast-imaging-and-reports-form.json";
import type { Answers } from "./answers";
import { allElements, parseForm } from "./formDef";
import { evaluate, missingMandatory } from "./formState";
import { isVisible, type Subject, type VisitDraft } from "./ruleRunner";

// PE-317: the Imaging & reports form's own show/hide rules, run as the screen runs them.
const form = parseForm(imagingJson);
const el = (name: string) => allElements(form).find((e) => e.concept.name === name)!;
const coded = (name: string, answer: string): Answers => ({
  [el(name).concept.uuid]: el(name).concept.answers.find((a) => a.name === answer)!.uuid,
});
const subject: Subject = { uuid: "woman", gender: "Female", dateOfBirth: "1980-01-01", earlier: [] };
const draft: VisitDraft = { uuid: "new-imaging", encounterType: "Breast Imaging and Reports", encounterDateTime: new Date("2026-12-04T06:00:00Z") };
const shown = (answers: Answers): string[] => {
  const view = evaluate(form, answers, subject, draft);
  return allElements(form)
    .filter((e) => isVisible(view.statuses, e))
    .map((e) => e.concept.name);
};
const ALWAYS = ["PS Imaging performed", "PS Biopsy status", "PS Additional documents"];
const MAMMOGRAM = [
  "PS Mammogram BI-RADS",
  "PS Breast density",
  "PS Left CC mammogram DICOM",
  "PS Left MLO mammogram DICOM",
  "PS Right CC mammogram DICOM",
  "PS Right MLO mammogram DICOM",
  "PS Other mammogram views DICOM",
  "PS Mammogram report",
];
const ULTRASOUND = ["PS Ultrasound BI-RADS", "PS Left breast ultrasound images", "PS Right breast ultrasound images", "PS Ultrasound report"];

describe("Imaging & reports show/hide rules", () => {
  it("asks only what imaging was done and the biopsy status at first", () => {
    expect(shown({}).sort()).toEqual([...ALWAYS].sort());
  });

  it("opens the mammography questions for a mammogram", () => {
    expect(shown(coded("PS Imaging performed", "Mammogram")).sort()).toEqual([...ALWAYS, ...MAMMOGRAM].sort());
  });

  it("opens the ultrasound questions for an ultrasound", () => {
    expect(shown(coded("PS Imaging performed", "Ultrasound")).sort()).toEqual([...ALWAYS, ...ULTRASOUND].sort());
  });

  it("opens both for both, and neither when imaging was not performed", () => {
    expect(shown(coded("PS Imaging performed", "Mammogram and ultrasound")).sort()).toEqual(
      [...ALWAYS, ...MAMMOGRAM, ...ULTRASOUND].sort(),
    );
    expect(shown(coded("PS Imaging performed", "Not performed")).sort()).toEqual([...ALWAYS].sort());
  });

  it("asks for the biopsy result and report only once the result is available", () => {
    expect(shown(coded("PS Biopsy status", "Done – result awaited"))).not.toContain("PS Biopsy result");
    const available = shown(coded("PS Biopsy status", "Result available"));
    expect(available).toContain("PS Biopsy result");
    expect(available).toContain("PS Biopsy report");
  });

  it("requires the results of the tests performed, and never a file", () => {
    const answers = { ...coded("PS Imaging performed", "Mammogram"), ...coded("PS Biopsy status", "Not advised") };
    const view = evaluate(form, answers, subject, draft);
    expect(missingMandatory(form, view.statuses, view.answers).map((m) => m.element.concept.name).sort()).toEqual([
      "PS Breast density",
      "PS Mammogram BI-RADS",
    ]);
  });
});
