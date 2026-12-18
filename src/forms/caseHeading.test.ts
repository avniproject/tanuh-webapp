import { describe, expect, it } from "vitest";
import { caseHeading } from "./caseHeading";

describe("caseHeading", () => {
  it("prefixes Case to a real id when the queue is on", () => {
    expect(caseHeading("P9003ORA001", true)).toBe("Case P9003ORA001");
  });
  it("keeps the neutral label when there is no id and the queue is on", () => {
    expect(caseHeading("", true)).toBe("Patient review");
    expect(caseHeading(undefined, true)).toBe("Patient review");
    expect(caseHeading("   ", true)).toBe("Patient review");
  });
  it("shows the bare id when the queue is off", () => {
    expect(caseHeading("P9003ORA001", false)).toBe("P9003ORA001");
  });
  it("keeps the neutral label when there is no id and the queue is off", () => {
    expect(caseHeading(undefined, false)).toBe("Patient review");
  });
  it("reads a number as its digits", () => {
    expect(caseHeading(9003, true)).toBe("Case 9003");
    expect(caseHeading(9003, false)).toBe("9003");
  });
  it("reads anything else that is not text as no id, without throwing", () => {
    expect(caseHeading({ id: "P9003ORA001" }, true)).toBe("Patient review");
    expect(caseHeading(["P9003ORA001"], false)).toBe("Patient review");
  });
});
