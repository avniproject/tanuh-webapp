import { describe, expect, it } from "vitest";
import screeningJson from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import { allElements, parseForm } from "@/forms/engine/formDef";
import { answeredSections } from "@/forms/readonly/answered";
import { SCREENING_VIEW_SKIP } from "./breastConcepts";

// The screening questionnaire (Tanuh UAT, 7 Dec 2026) saves three texts written for the patient on
// the phone: a result line addressed to her, advice, and "Scan to watch… Tap the image to enlarge
// it." Shown to a clinician on the web they are untrue, so the read-only view leaves them out.
describe("the screening responses a clinician reads", () => {
  const form = parseForm(screeningJson);
  const byConcept = (name: string) => allElements(form).find((e) => e.concept.name === name);

  it("leaves out the texts written for the patient on the phone, and the risk class shown elsewhere", () => {
    const patientFacing = ["PS Breast risk result summary", "PS Breast screening advice", "PS Self-breast examination video QR"];
    for (const name of patientFacing) expect(byConcept(name), name).toBeDefined();
    const answers = Object.fromEntries(patientFacing.map((name) => [byConcept(name)!.concept.uuid, "Your responses suggest…"]));
    const shown = answeredSections(form, answers, SCREENING_VIEW_SKIP).flatMap((s) => s.rows.map((r) => r.element.concept.name));
    for (const name of patientFacing) expect(shown).not.toContain(name);
    expect(SCREENING_VIEW_SKIP.has("PS Risk Class")).toBe(true);
  });
});
