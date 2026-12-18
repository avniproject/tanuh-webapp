import { describe, expect, it } from "vitest";
import riskJson from "./__fixtures__/breast-cancer-risk-assessment-form.json";
import screeningJson from "./__fixtures__/breast-cancer-screening-questionnaire.json";
import clinicianJson from "./__fixtures__/breast-clinician-assessment-form.json";
import { buildObservations, type Answers } from "./answers";
import { allElements, parseForm, type ElementDef } from "./formDef";
import { evaluate, misformedAnswers, missingMandatory, sectionProgress } from "./formState";
import { isVisible, type Subject, type VisitDraft } from "./ruleRunner";

const risk = parseForm(riskJson);
const screening = parseForm(screeningJson);
const clinician = parseForm(clinicianJson);
const byConcept = (name: string, form = risk): ElementDef => {
  const hit = allElements(form).filter((e) => e.concept.name === name);
  if (hit.length !== 1) throw new Error(`${name}: ${hit.length}`);
  return hit[0];
};
const answer = (e: ElementDef, name: string): string => e.concept.answers.find((a) => a.name === name)!.uuid;
const draft: VisitDraft = { uuid: "draft", encounterType: "Breast Cancer Risk Assessment", encounterDateTime: new Date() };
const woman = (atScreening: Answers = {}): Subject => ({
  uuid: "woman",
  gender: "Female",
  dateOfBirth: "1980-01-01",
  earlier: [
    {
      uuid: "screening",
      encounterType: "Breast Cancer Screening",
      encounterDateTime: new Date(Date.now() - 5 * 86400000).toISOString(),
      cancelDateTime: null,
      answers: atScreening,
      concepts: allElements(screening).map((e) => e.concept),
    },
  ],
});

describe("evaluate", () => {
  it("writes a value the form computes into the answers", () => {
    const age = byConcept("PS Age years");
    const view = evaluate(risk, {}, woman(), draft);
    expect(view.answers[age.concept.uuid]).toBeGreaterThan(40);
  });

  it("shows a follow-up question once its question is answered that way, in the same pass", () => {
    const ethnicity = byConcept("PS Ethnicity");
    const other = byConcept("PS Other ethnicity details");
    expect(isVisible(evaluate(risk, {}, woman(), draft).statuses, other)).toBe(false);
    const view = evaluate(risk, { [ethnicity.concept.uuid]: answer(ethnicity, "Other") }, woman(), draft);
    expect(isVisible(view.statuses, other)).toBe(true);
  });
});

describe("what is sent", () => {
  it("leaves out an answer typed into a question that a later answer hid", () => {
    const ethnicity = byConcept("PS Ethnicity");
    const other = byConcept("PS Other ethnicity details");
    const typed: Answers = {
      [ethnicity.concept.uuid]: ethnicity.concept.answers.find((a) => a.name !== "Other")!.uuid,
      [other.concept.uuid]: "typed before she changed her mind",
    };
    const view = evaluate(risk, typed, woman(), draft);
    const sent = buildObservations(risk, (e, row) => isVisible(view.statuses, e, row), view.answers);
    expect(sent).not.toHaveProperty("PS Other ethnicity details");
    expect(sent["PS Ethnicity"]).toBe(ethnicity.concept.answers.find((a) => a.name !== "Other")!.name);
  });

  it("sends coded answers by name and question-group rows as a list of records", () => {
    const records = byConcept("PS Thyroid treatment records");
    const type = byConcept("PS Thyroid treatment type");
    const at = byConcept("PS Age at thyroid treatment years");
    const answers: Answers = {
      [records.concept.uuid]: [{ [type.concept.uuid]: type.concept.answers[0].uuid, [at.concept.uuid]: 41 }],
    };
    const sent = buildObservations(risk, () => true, answers);
    expect(sent["PS Thyroid treatment records"]).toEqual([
      { "PS Thyroid treatment type": type.concept.answers[0].name, "PS Age at thyroid treatment years": 41 },
    ]);
  });
});

describe("missingMandatory", () => {
  it("names a visible mandatory question with no answer, and not a hidden one", () => {
    const view = evaluate(risk, {}, woman(), draft);
    const missing = missingMandatory(risk, view.statuses, view.answers).map((m) => m.element.concept.name);
    expect(missing).toContain("PS Height cm");
    expect(missing).not.toContain("PS Menstrual cycles regular"); // hidden: the screening has no menopause answer
    expect(missing).not.toContain("PS Age years"); // computed, not mandatory
  });

  it("is empty once every visible mandatory question is answered", () => {
    const classification = byConcept("PS Clinician risk classification", clinician);
    const notes = byConcept("PS Clinician case notes", clinician);
    // The live form (round uat70) added a mandatory Final diagnosis on its Diagnosis page.
    const diagnosis = byConcept("PS Final diagnosis", clinician);
    const view = evaluate(
      clinician,
      {
        [classification.concept.uuid]: classification.concept.answers[0].uuid,
        [notes.concept.uuid]: "Seen.",
        [diagnosis.concept.uuid]: diagnosis.concept.answers[0].uuid,
      },
      woman(),
      { ...draft, encounterType: "Breast Clinician Assessment" },
    );
    expect(missingMandatory(clinician, view.statuses, view.answers)).toEqual([]);
  });

  it("asks for the mandatory fields of each row of a question group that has rows", () => {
    const history = byConcept("PS Family cancer history", screening);
    const relatives = byConcept("PS Relatives with cancer", screening);
    const relationship = byConcept("PS Relative relationship", screening);
    const answers: Answers = {
      [history.concept.uuid]: answer(history, "Yes"),
      [relatives.concept.uuid]: [{}, { [relationship.concept.uuid]: relationship.concept.answers[0].uuid }],
    };
    const view = evaluate(screening, answers, { ...woman(), earlier: [] }, { ...draft, encounterType: "Breast Cancer Screening" });
    const rows = missingMandatory(screening, view.statuses, view.answers)
      .filter((m) => m.element.uuid === relationship.uuid)
      .map((m) => m.row);
    expect(rows).toEqual([0]);
  });
});

describe("an answer whose question is hidden", () => {
  // PE-317 review (Adam, 9 Dec): Avni's own data entry drops a hidden answer and checks again until
  // no further answers are hidden. Here the hidden answer kept opening its follow-up questions.
  it("is dropped, and so are the follow-ups it opened, down the chain", () => {
    const disease = byConcept("PS Thyroid disease");
    const medication = byConcept("PS Thyroid medication");
    const taken = byConcept("PS Thyroid medications taken");
    const duration = byConcept("PS Thyroid medication duration");
    const filled: Answers = {
      [disease.concept.uuid]: answer(disease, "Yes"),
      [medication.concept.uuid]: answer(medication, "Yes"),
      [taken.concept.uuid]: [taken.concept.answers[0].uuid],
      [duration.concept.uuid]: duration.concept.answers[0].uuid,
    };
    const open = evaluate(risk, filled, woman(), draft);
    expect(isVisible(open.statuses, taken)).toBe(true);
    expect(isVisible(open.statuses, duration)).toBe(true);

    const closed = evaluate(risk, { ...filled, [disease.concept.uuid]: answer(disease, "No") }, woman(), draft);
    for (const e of [medication, taken, duration]) {
      expect(isVisible(closed.statuses, e), e.concept.name).toBe(false);
      expect(closed.answers[e.concept.uuid], e.concept.name).toBeUndefined();
    }
    const missing = missingMandatory(risk, closed.statuses, closed.answers).map((m) => m.element.concept.name);
    expect(missing).not.toContain("PS Thyroid medications taken");
    expect(missing).not.toContain("PS Thyroid medication duration");
    const sent = buildObservations(risk, (e, row) => isVisible(closed.statuses, e, row), closed.answers);
    expect(Object.keys(sent).filter((k) => /thyroid medic/i.test(k))).toEqual([]);
  });
});

describe("a choice the question no longer offers", () => {
  // PE-414 (18 Dec): the ethnicity sub-category kept the earlier group's choice after the ethnicity
  // changed, while the field showed "Select". Avni's own library drops a choice a rule takes away.
  // Here two questions of the form are given a rule that takes a choice away once ethnicity is Other.
  const ethnicity = byConcept("PS Ethnicity");
  const other = ethnicity.concept.answers.find((a) => /other/i.test(a.name))!;
  const notOther = ethnicity.concept.answers.find((a) => a.uuid !== other.uuid)!;
  const takesAway = (answerUuid: string) =>
    `'use strict'; ({params, imports}) => { const taken = new imports.rulesConfig.RuleCondition({encounter: params.entity, formElement: params.formElement}).when.valueInEncounter("${ethnicity.concept.uuid}").containsAnswerConceptName("${other.uuid}").matches(); return new imports.rulesConfig.FormElementStatus(params.formElement.uuid, true, null, taken ? [{concept: {uuid: "${answerUuid}"}}] : [], []); };`;
  const single = byConcept("PS Lump size");
  const multi = byConcept("PS Thyroid medications taken");
  const [goneSingle, keptSingle] = single.concept.answers.map((a) => a.uuid);
  const [goneMulti, keptMulti] = multi.concept.answers.map((a) => a.uuid);
  const rules: Record<string, string> = { [single.uuid]: takesAway(goneSingle), [multi.uuid]: takesAway(goneMulti) };
  const form = parseForm({
    ...riskJson,
    formElementGroups: riskJson.formElementGroups.map((g) => ({
      ...g,
      formElements: g.formElements.map((e) => (rules[e.uuid] ? { ...e, rule: rules[e.uuid] } : e)),
    })),
  });
  const withEthnicity = (answerUuid: string, rest: Answers): Answers => ({ [ethnicity.concept.uuid]: answerUuid, ...rest });

  it("is dropped from a single-choice answer, and from a multiple-choice one, leaving the rest", () => {
    const chosen = { [single.concept.uuid]: goneSingle, [multi.concept.uuid]: [goneMulti, keptMulti] };
    const before = evaluate(form, withEthnicity(notOther.uuid, chosen), woman(), draft);
    expect(before.answers[single.concept.uuid]).toBe(goneSingle);
    expect(before.answers[multi.concept.uuid]).toEqual([goneMulti, keptMulti]);

    const after = evaluate(form, withEthnicity(other.uuid, chosen), woman(), draft);
    expect(after.answers[single.concept.uuid]).toBeUndefined();
    expect(after.answers[multi.concept.uuid]).toEqual([keptMulti]);
  });

  it("does not come back when the choice is offered again, once the screen keeps the settled answers", () => {
    const chosen = { [single.concept.uuid]: goneSingle, [multi.concept.uuid]: [goneMulti, keptMulti] };
    const taken = evaluate(form, withEthnicity(other.uuid, chosen), woman(), draft).answers;
    const back = evaluate(form, { ...taken, [ethnicity.concept.uuid]: notOther.uuid }, woman(), draft);
    expect(back.answers[single.concept.uuid]).toBeUndefined();
    expect(back.answers[multi.concept.uuid]).toEqual([keptMulti]);
  });

  it("leaves a choice still offered alone, and empties a multiple-choice answer with nothing left", () => {
    const chosen = { [single.concept.uuid]: keptSingle, [multi.concept.uuid]: [goneMulti] };
    const after = evaluate(form, withEthnicity(other.uuid, chosen), woman(), draft);
    expect(after.answers[single.concept.uuid]).toBe(keptSingle);
    expect(after.answers[multi.concept.uuid]).toBeUndefined();
  });
});

describe("misformedAnswers", () => {
  it("finds a number out of range in a question-group row, as well as at the top", () => {
    const strict = structuredClone(screening);
    const history = byConcept("PS Family cancer history", strict);
    const relatives = byConcept("PS Relatives with cancer", strict);
    const relationship = byConcept("PS Relative relationship", strict);
    const ageAt = allElements(strict).find((e) => e.name.startsWith("How old was this relative"))!;
    ageAt.concept.lowAbsolute = 0;
    ageAt.concept.highAbsolute = 120;
    const row = (age: number) => ({ [relationship.concept.uuid]: relationship.concept.answers[0].uuid, [ageAt.concept.uuid]: age });
    const answers: Answers = { [history.concept.uuid]: answer(history, "Yes"), [relatives.concept.uuid]: [row(45), row(450)] };
    const view = evaluate(strict, answers, { ...woman(), earlier: [] }, { ...draft, encounterType: "Breast Cancer Screening" });
    expect(misformedAnswers(strict, view.statuses, view.answers).map((m) => [m.element.uuid, m.row])).toEqual([[ageAt.uuid, 1]]);
  });
});

describe("sectionProgress", () => {
  it("counts the visible mandatory questions of a section and how many are answered", () => {
    const page = risk.pages.find((p) => p.name === "General information")!;
    const height = byConcept("PS Height cm");
    const before = sectionProgress(risk, page, evaluate(risk, {}, woman(), draft));
    const after = sectionProgress(risk, page, evaluate(risk, { [height.concept.uuid]: 158 }, woman(), draft));
    expect(before).toMatchObject({ total: 2, done: 0, notApplicable: false });
    expect(after).toMatchObject({ total: 2, done: 1 });
  });

  it("marks a section with no visible question as not applicable", () => {
    const page = risk.pages.find((p) => p.name === "Fertility history")!;
    expect(sectionProgress(risk, page, evaluate(risk, {}, woman(), draft)).notApplicable).toBe(true);
  });
});
