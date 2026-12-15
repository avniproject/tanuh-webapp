import { describe, expect, it } from "vitest";
import type { Context, DayCount, RuleInfo } from "./api/types";
import { latestDay, levelOf, ruleTitle, shownCounts, visitName, visits } from "./days";

const day = (start: string, future = false): DayCount => ({
  start,
  end: start,
  future,
  records: 30,
  failed: 7,
  unplaced: 4,
  by_type: {
    oral_screening: { records: 10, failed: 3, unplaced: 1 },
    oral_image: { records: 20, failed: 4, unplaced: 3 },
  },
});

describe("shownCounts", () => {
  it("adds up the record types it is given, counting nothing for one the day has none of", () => {
    expect(shownCounts(day("2026-11-24"), { among: ["oral_screening", "oral_image", "cbac"] })).toEqual({
      records: 30,
      failed: 7,
      unplaced: 4,
    });
    expect(shownCounts(day("2026-11-24"), { among: ["oral_screening"] })).toEqual({
      records: 10,
      failed: 3,
      unplaced: 1,
    });
  });

  it("counts one record type alone, and nothing when the day has none of it", () => {
    expect(shownCounts(day("2026-11-24"), { only: "oral_screening", leaveOut: "oral_image" })).toEqual({
      records: 10,
      failed: 3,
      unplaced: 1,
    });
    expect(shownCounts(day("2026-11-24"), { only: "cbac" })).toEqual({ records: 0, failed: 0, unplaced: 0 });
  });

  it("leaves out one record type", () => {
    expect(shownCounts(day("2026-11-24"), { leaveOut: "oral_image" })).toEqual({ records: 10, failed: 3, unplaced: 1 });
  });

  it("keeps everything without a type to keep or leave out, or when the type is absent", () => {
    const all = { records: 30, failed: 7, unplaced: 4 };
    expect(shownCounts(day("2026-11-24"))).toEqual(all);
    expect(shownCounts(day("2026-11-24"), { leaveOut: "cbac" })).toEqual(all);
  });
});

describe("latestDay", () => {
  it("is the last bucket not in the future", () => {
    const days = [day("2026-11-23"), day("2026-11-24"), day("2026-11-25", true)];
    expect(latestDay(days)?.start).toBe("2026-11-24");
  });

  it("is null when every bucket is still to come", () => {
    expect(latestDay([day("2026-11-30", true)])).toBeNull();
  });
});

describe("levelOf", () => {
  it("is 0 only for no records, and the top step for the busiest", () => {
    expect(levelOf(0, 14)).toBe(0);
    expect(levelOf(1, 14)).toBe(1);
    expect(levelOf(14, 14)).toBe(4);
    expect(levelOf(3, 0)).toBe(0);
  });
});

describe("visits", () => {
  const context = {
    photo_record_type: "oral_image",
    visit_types: [
      { key: "oral_screening", label: "Oral screening" },
      { key: "breast_cancer_screening", label: "Breast cancer screening" },
    ],
  } as Context;

  it("counts the selected visit type alone", () => {
    expect(visits(context, "breast_cancer_screening")).toEqual({ only: "breast_cancer_screening" });
  });

  it("counts the tenant's visit types when none is selected", () => {
    expect(visits(context, null)).toEqual({ among: ["oral_screening", "breast_cancer_screening"] });
  });
});

describe("visitName", () => {
  it("drops the explanation in brackets", () => {
    expect(visitName("Breast cancer screening (Avni Breast Cancer Screening Questionnaire)")).toBe(
      "Breast cancer screening",
    );
  });

  it("leaves a label without one as it is", () => {
    expect(visitName("Registration")).toBe("Registration");
  });
});

describe("ruleTitle", () => {
  const info = (rule_id: string, title: string | null, record_types: string[]): RuleInfo => ({
    rule_id,
    title,
    dimension: "sufficiency.protocol",
    feeds: "sufficiency",
    kind: "record",
    engine: "expression",
    plugin: null,
    record_types,
    scored: true,
    scores_on: "rate",
    blocking: false,
    explanations: [],
  });
  const rules = {
    "SP-002": info("SP-002", "Risk-factor fields incomplete", ["cbac"]),
    "samvit:ORAL-001": info("samvit:ORAL-001", "Risk-factor fields incomplete", ["oral_screening"]),
    "SM-001": info("SM-001", "No photos", ["oral_screening"]),
    "QP-001": info("QP-001", null, ["cbac"]),
  };
  const context = { visit_types: [{ key: "oral_screening", label: "Oral screening (Avni Oral Screening)" }] } as Context;

  it("shows a title no other rule has as it is", () => {
    expect(ruleTitle("SM-001", rules, context)).toBe("No photos");
  });

  it("names the visit type of a rule whose title another rule shares", () => {
    expect(ruleTitle("samvit:ORAL-001", rules, context)).toBe("Risk-factor fields incomplete (Oral screening)");
  });

  it("names a record type that is not a visit type by its key", () => {
    expect(ruleTitle("SP-002", rules, context)).toBe("Risk-factor fields incomplete (cbac)");
  });

  it("falls back to the id for a rule with no title", () => {
    expect(ruleTitle("QP-001", rules, context)).toBe("QP-001");
    expect(ruleTitle("GONE-1", rules, context)).toBe("GONE-1");
  });
});
