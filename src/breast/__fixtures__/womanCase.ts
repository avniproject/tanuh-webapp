// A woman's case as the page holds it, on the real forms, for the tests of what the page does with it.
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import riskJson from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import screeningJson from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import clinicianJson from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingJson from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import type { Answers } from "@/forms/engine/answers";
import { allElements, parseForm, type ElementDef } from "@/forms/engine/formDef";
import { BREAST_VISITS, type ClinicianFormKey } from "../breastConcepts";
import type { WomanCase } from "../womanCase";

export const forms = { screening: parseForm(screeningJson), assessment: parseForm(riskJson), imaging: parseForm(imagingJson), clinician: parseForm(clinicianJson) };
export type FormKey = keyof typeof forms;

export const el = (form: FormKey, name: string): ElementDef => allElements(forms[form]).find((e) => e.concept.name === name)!;
/** An answer by name, keyed the way a form holds it. */
export const coded = (form: FormKey, name: string, answer: string): Answers => ({
  [el(form, name).concept.uuid]: el(form, name).concept.answers.find((a) => a.name === answer)!.uuid,
});
export const given = (form: FormKey, name: string, value: Answers[string]): Answers => ({ [el(form, name).concept.uuid]: value });

/** A completed visit of one form. `modified`: when it was last saved. */
export const made = (form: FormKey, ID: string, on: string, observations: Record<string, unknown>, modified = on): EncounterApiResponse =>
  ({
    ID,
    "Subject ID": "w",
    "Encounter type": BREAST_VISITS[form].name,
    "Encounter date time": on,
    "Cancel date time": null,
    Voided: false,
    observations,
    audit: { "Last modified at": modified, "Last modified by": "dr.one" },
  }) as unknown as EncounterApiResponse;

/** Her case, with the forms saved so far. Her area has one hospital. */
export const womanWith = (screening: Record<string, unknown>, submitted: Partial<Record<ClinicianFormKey, EncounterApiResponse>> = {}, screenedOn = "2026-12-01T05:00:00.000Z"): WomanCase => {
  const s = made("screening", "s", screenedOn, screening);
  const visits = (form: ClinicianFormKey) => (submitted[form] ? [submitted[form]] : []);
  return {
    screening: s,
    subject: { ID: "w", observations: { Gender: "Female", "Date of birth": "1980-01-01" } } as unknown as SubjectApiResponse,
    forms,
    visits: { screening: [s], assessment: visits("assessment"), imaging: visits("imaging"), clinician: visits("clinician") },
    submitted: { assessment: null, imaging: null, clinician: null, ...submitted },
    booked: { assessment: null, imaging: null, clinician: null },
    nextReferralAt: null,
    earlier: [],
    newerScreening: false,
    placesOf: () => [{ uuid: "h1", name: "Devanahalli MC", type: "Mammography Centre" }],
    placesFailed: false,
  };
};
