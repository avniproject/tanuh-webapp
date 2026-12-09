import { describe, expect, it } from "vitest";
import { allElements, breaksFormat, breaksRange, parseForm } from "./formDef";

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

describe("valid format", () => {
  const oneDecimal = { regex: "^\\d+(\\.\\d)?$", descriptionKey: "Enter at most one decimal place" };
  const [height] = allElements(parseForm(form([question("Height", { validFormat: oneDecimal })])));

  it("reads the pattern and its message from the form", () => {
    expect(height.validFormat).toEqual({ regex: "^\\d+(\\.\\d)?$", message: "Enter at most one decimal place" });
  });

  it("allows one decimal and refuses two, and never minds a blank", () => {
    expect(breaksFormat(height, 152.5)).toBe(false);
    expect(breaksFormat(height, 152)).toBe(false);
    expect(breaksFormat(height, 152.55)).toBe(true);
    expect(breaksFormat(height, "61.44")).toBe(true);
    expect(breaksFormat(height, undefined)).toBe(false);
    expect(breaksFormat(height, "")).toBe(false);
  });

  it("does not enforce a pattern the browser cannot read", () => {
    const [bad] = allElements(parseForm(form([question("Bad", { validFormat: { regex: "(" } })])));
    expect(bad.validFormat).toBeNull();
  });
});

describe("range", () => {
  const numeric = (name: string, low: number | null, high: number | null) => {
    const q = question(name);
    return { ...q, concept: { ...q.concept, dataType: "Numeric", lowAbsolute: low, highAbsolute: high } };
  };
  const [weight] = allElements(parseForm(form([numeric("Weight", 10, 250)])));
  const [onlyLow] = allElements(parseForm(form([numeric("Age", 18, null)])));

  it("refuses a number outside the question's limits, and never minds a blank", () => {
    expect(breaksRange(weight, 62.5)).toBe(false);
    expect(breaksRange(weight, 9)).toBe(true);
    expect(breaksRange(weight, 251)).toBe(true);
    expect(breaksRange(weight, undefined)).toBe(false);
    expect(breaksRange(weight, "")).toBe(false);
    expect(breaksRange(onlyLow, 17)).toBe(true);
    expect(breaksRange(onlyLow, 99)).toBe(false);
  });
});
