import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { auditEntries } from "./audit";

const visit = (type: string, observations: Record<string, unknown>, audit: EncounterApiResponse["audit"]): EncounterApiResponse => ({
  ID: `enc-${type}`,
  "Subject ID": "w1",
  "Subject external ID": null,
  "Subject type": "Patient",
  Voided: false,
  "External ID": null,
  "Encounter type": type,
  "Encounter date time": "2026-12-01T05:00:00.000Z",
  "Earliest scheduled date": null,
  "Max scheduled date": null,
  "Cancel date time": null,
  observations,
  audit,
});

const screening = visit("Breast Cancer Screening", {}, { "Created by": "flw.one", "Created at": "2026-12-01T09:00:00.000Z" });

describe("auditEntries", () => {
  it("says who recorded the screening and that no form is saved yet", () => {
    expect(auditEntries({ screening, submitted: { assessment: null, imaging: null, clinician: null } }, "Initial screening")).toEqual([
      { step: "Initial screening", event: "Recorded on the phone", who: "flw.one", when: "2026-12-01T05:00:00.000Z" },
      { step: "Detailed assessment", event: "Not saved yet", who: null, when: null },
      { step: "Imaging & reports", event: "Not saved yet", who: null, when: null },
      { step: "Clinician review", event: "Not saved yet", who: null, when: null },
    ]);
  });

  it("says who changed the screening since, and when", () => {
    const at = { "Created by": "flw.one", "Created at": "2026-12-01T09:00:00.000Z", "Last modified by": "flw.two" };
    const rows = (changedAt: string) =>
      auditEntries({ screening: { ...screening, audit: { ...at, "Last modified at": changedAt } }, submitted: { assessment: null, imaging: null, clinician: null } }, "Initial screening");
    expect(rows("2026-12-08T10:00:00.000Z").slice(0, 2)).toEqual([
      { step: "Initial screening", event: "Recorded on the phone", who: "flw.one", when: "2026-12-01T05:00:00.000Z" },
      { step: "Initial screening", event: "Last changed", who: "flw.two", when: "2026-12-08T10:00:00.000Z" },
    ]);
    expect(rows("2026-12-01T09:00:00.000Z")).toHaveLength(4);
  });

  it("gives one row to a form saved once, and two to one changed since", () => {
    const once = visit("Breast Cancer Risk Assessment", {}, {
      "Created by": "nurse.a",
      "Created at": "2026-12-02T10:00:00.000Z",
      "Last modified by": "nurse.a",
      "Last modified at": "2026-12-02T10:00:00.000Z",
    });
    const changed = visit("Breast Imaging and Reports", { "PS Imaging form status": "Draft" }, {
      "Created by": "radiology.desk",
      "Created at": "2026-12-03T10:00:00.000Z",
      "Last modified by": "dr.b",
      "Last modified at": "2026-12-04T11:00:00.000Z",
    });
    const rows = auditEntries({ screening, submitted: { assessment: once, imaging: changed, clinician: null } }, "Initial screening");
    expect(rows.slice(1, 4)).toEqual([
      { step: "Detailed assessment", event: "Saved · Submitted", who: "nurse.a", when: "2026-12-02T10:00:00.000Z" },
      { step: "Imaging & reports", event: "First saved", who: "radiology.desk", when: "2026-12-03T10:00:00.000Z" },
      { step: "Imaging & reports", event: "Last changed · Draft", who: "dr.b", when: "2026-12-04T11:00:00.000Z" },
    ]);
  });

  it("calls the creation of a booked visit a booking", () => {
    const clinician = {
      ...visit("Breast Clinician Assessment", {}, {
        "Created by": "nurse.a",
        "Created at": "2026-12-02T10:00:00.000Z",
        "Last modified by": "dr.b",
        "Last modified at": "2026-12-05T07:00:00.000Z",
      }),
      "Earliest scheduled date": "2026-12-02T00:00:00.000Z",
    };
    const rows = auditEntries({ screening, submitted: { assessment: null, imaging: null, clinician } }, "Initial screening");
    expect(rows.slice(-2).map((r) => r.event)).toEqual(["Booked", "Last changed · Submitted"]);
  });

  it("adds who marked the case complete and when", () => {
    const clinician = visit(
      "Breast Clinician Assessment",
      { "PS Case status": "Completed", "PS Case completed by": "Dr B", "PS Case completed on": "2026-12-05T08:00:00.000Z" },
      { "Created by": "dr.b", "Created at": "2026-12-05T07:00:00.000Z", "Last modified by": "dr.b", "Last modified at": "2026-12-05T08:00:00.000Z" },
    );
    const rows = auditEntries({ screening, submitted: { assessment: null, imaging: null, clinician } }, "Initial screening");
    expect(rows.at(-1)).toEqual({ step: "Case", event: "Marked complete", who: "Dr B", when: "2026-12-05T08:00:00.000Z" });
  });

  it("still says who marked it complete once the case has been opened again", () => {
    const clinician = visit(
      "Breast Clinician Assessment",
      { "PS Case status": "Open", "PS Case completed by": "Dr B", "PS Case completed on": "2026-12-05T08:00:00.000Z" },
      { "Created by": "dr.b", "Created at": "2026-12-05T07:00:00.000Z", "Last modified by": "dr.c", "Last modified at": "2026-12-09T08:00:00.000Z" },
    );
    const rows = auditEntries({ screening, submitted: { assessment: null, imaging: null, clinician } }, "Initial screening");
    expect(rows.at(-1)).toEqual({ step: "Case", event: "Marked complete, opened again since", who: "Dr B", when: "2026-12-05T08:00:00.000Z" });
  });

  it("leaves who and when empty when Avni did not record them", () => {
    const bare = { ...screening, audit: undefined };
    expect(auditEntries({ screening: bare, submitted: { assessment: null, imaging: null, clinician: null } }, "Initial screening")[0]).toMatchObject({
      who: null,
    });
  });
});
