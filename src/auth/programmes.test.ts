import { describe, expect, it } from "vitest";
import type { MeResponse } from "./authContext";
import { allocatedProgrammes, landingPath, movedOralPath, programmeOfPath, showsSections } from "./programmes";

const me = (...groups: Array<string | [string, boolean]>): MeResponse => ({
  userUUID: "u",
  username: "u@tanuh_uat",
  name: "U",
  myUserGroups: groups.map((g, i) => {
    const [groupName, voided] = typeof g === "string" ? [g, false] : g;
    return { uuid: `m${i}`, groupUuid: `g${i}`, groupName, voided };
  }),
});

describe("allocatedProgrammes", () => {
  it("gives a Physician the oral programme only", () => {
    expect(allocatedProgrammes(me("Physician", "Everyone"))).toEqual(["oral"]);
  });
  it("gives an Oral Cancer Clinician, the Physician group's new name, the oral programme only", () => {
    expect(allocatedProgrammes(me("Oral Cancer Clinician", "Everyone"))).toEqual(["oral"]);
  });
  it("lists the oral programme once for a member of the group under both names", () => {
    expect(allocatedProgrammes(me("Oral Cancer Clinician", "Physician"))).toEqual(["oral"]);
  });
  it("gives a Breast Cancer Clinician the breast programme only", () => {
    expect(allocatedProgrammes(me("Breast Cancer Clinician", "Everyone"))).toEqual(["breast"]);
  });
  it("gives both, oral first, to a member of both groups", () => {
    expect(allocatedProgrammes(me("Breast Cancer Clinician", "Physician"))).toEqual(["oral", "breast"]);
  });
  it("gives nothing to a member of neither group, or to no groups at all", () => {
    expect(allocatedProgrammes(me("Everyone", "CHO"))).toEqual([]);
    expect(allocatedProgrammes({ userUUID: "u", username: "u", name: "U" })).toEqual([]);
  });
  it("ignores a membership that has been removed", () => {
    expect(allocatedProgrammes(me(["Breast Cancer Clinician", true], "Physician"))).toEqual(["oral"]);
  });
});

describe("landingPath", () => {
  it("opens the first allocated programme", () => {
    expect(landingPath(["oral", "breast"])).toBe("/oral-cancer-screening/pending");
    expect(landingPath(["breast"])).toBe("/breast-cancer-screening");
  });
  it("opens the no-programme page when nothing is allocated", () => {
    expect(landingPath([])).toBe("/no-programme");
  });
});

describe("programmeOfPath", () => {
  it("places each clinician screen in its programme", () => {
    expect(programmeOfPath("/oral-cancer-screening")).toBe("oral");
    expect(programmeOfPath("/oral-cancer-screening/pending")).toBe("oral");
    expect(programmeOfPath("/oral-cancer-screening/completed")).toBe("oral");
    expect(programmeOfPath("/oral-cancer-screening/review/abc")).toBe("oral");
    expect(programmeOfPath("/oral-cancer-screening/case/abc")).toBe("oral");
    // The module's first addresses, which now lead to the ones above.
    expect(programmeOfPath("/pending")).toBe("oral");
    expect(programmeOfPath("/completed")).toBe("oral");
    expect(programmeOfPath("/review/abc")).toBe("oral");
    expect(programmeOfPath("/case/abc")).toBe("oral");
    expect(programmeOfPath("/breast-cancer-screening")).toBe("breast");
    expect(programmeOfPath("/breast-cancer-screening/subject/abc")).toBe("breast");
    // The module's first address, which now leads to the one above.
    expect(programmeOfPath("/breast")).toBe("breast");
    expect(programmeOfPath("/breast/woman/abc")).toBe("breast");
  });
  it("places other screens in no programme", () => {
    expect(programmeOfPath("/data-quality/health")).toBeNull();
    expect(programmeOfPath("/breastfeeding")).toBeNull();
    expect(programmeOfPath("/breast-cancer-screenings")).toBeNull();
  });
});

describe("movedOralPath", () => {
  it("gives each of the oral module's first addresses its new one", () => {
    expect(movedOralPath("/pending")).toBe("/oral-cancer-screening/pending");
    expect(movedOralPath("/completed")).toBe("/oral-cancer-screening/completed");
    expect(movedOralPath("/review/abc")).toBe("/oral-cancer-screening/review/abc");
    expect(movedOralPath("/case/abc")).toBe("/oral-cancer-screening/case/abc");
  });
  it("leaves every other address alone", () => {
    expect(movedOralPath("/oral-cancer-screening/pending")).toBeNull();
    expect(movedOralPath("/breast-cancer-screening")).toBeNull();
    expect(movedOralPath("/pendingx")).toBeNull();
  });
});

describe("showsSections", () => {
  it("shows the header's module row for one module too when it carries a count", () => {
    // A clinician with only the breast module must still see her open-case count (PE-317 review).
    expect(showsSections([{ count: 5 }])).toBe(true);
    expect(showsSections([{ count: 0 }])).toBe(true);
    expect(showsSections([{ count: null }])).toBe(false);
    expect(showsSections([{ count: null }, { count: null }])).toBe(true);
    expect(showsSections([])).toBe(false);
  });
});
