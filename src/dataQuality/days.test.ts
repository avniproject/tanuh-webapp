import { describe, expect, it } from "vitest";
import type { Context, DayCount } from "./api/types";
import { latestDay, levelOf, shownCounts, visitName, visits } from "./days";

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
