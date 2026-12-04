import { describe, expect, it } from "vitest";
import { allElements, parseForm } from "./formDef";

const question = (name: string, extra: Record<string, unknown> = {}, conceptKeyValues: unknown[] = []) => ({
  uuid: `e-${name}`,
  name,
  displayOrder: 1,
  type: "SingleSelect",
  mandatory: false,
  keyValues: [],
  concept: { uuid: `c-${name}`, name, dataType: "Text", answers: [], keyValues: conceptKeyValues },
  ...extra,
});
const form = (formElements: unknown[]) => ({
  uuid: "f",
  name: "Form",
  formType: "Encounter",
  formElementGroups: [{ uuid: "g", name: "Page", displayOrder: 1, formElements }],
});

describe("parseForm", () => {
  it("leaves out a question Avni marks hidden, as the phone does, and a voided one", () => {
    const parsed = parseForm(
      form([
        question("Case notes"),
        question("PS Clinician form status", {}, [{ key: "hidden", value: true }]),
        question("PS Case status", {}, [{ key: "hidden", value: "true" }]),
        question("Removed", { voided: true }),
      ]),
    );
    expect(allElements(parsed).map((e) => e.name)).toEqual(["Case notes"]);
  });

  it("keeps a question whose hidden setting is off", () => {
    const parsed = parseForm(form([question("Shown", {}, [{ key: "hidden", value: false }])]));
    expect(allElements(parsed).map((e) => e.name)).toEqual(["Shown"]);
  });
});
