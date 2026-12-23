import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake Avni: one woman's visits, her forms and a catchment of one hospital.
const { server } = vi.hoisted(() => ({ server: { visits: [] as Record<string, unknown>[], forms: new Map<string, unknown>(), types: [] as string[] } }));
vi.mock("@/auth/httpClient", () => ({
  http: {
    get: async (url: string, options?: { params?: Record<string, string> }) => {
      const p = options?.params ?? {};
      const last = url.split("/").pop()!;
      if (url === "/api/impl/catchmentLocations") {
        return {
          data: {
            rootUuids: ["d"],
            nodes: [
              { uuid: "d", name: "Mysuru", type: "District", parentUuid: null },
              { uuid: "h", name: "JSS Hospital", type: "Mammography Centre", parentUuid: "d" },
            ],
          },
        };
      }
      if (url === "/web/addressLevelType") return { data: [] };
      if (url === "/web/encounterType/v2") return { data: server.types.map((name) => ({ name, uuid: name })) };
      if (url.startsWith("/web/form/")) {
        if (!server.forms.has(last)) throw new Error("Request failed with status code 500");
        return { data: server.forms.get(last) };
      }
      if (url.startsWith("/api/subject/")) return { data: { ID: last, observations: {} } };
      if (url.startsWith("/api/encounter/")) return { data: server.visits.find((v) => v.ID === last) };
      if (url === "/api/encounters") {
        // `answersAs`: Avni answers a visit type it cannot resolve with visits of every type.
        const hits = server.visits.filter((v) => (v.answersAs ?? v["Encounter type"]) === p.encounterType && v["Subject ID"] === p.subjectId);
        return { data: { content: hits } };
      }
      throw new Error(`not faked: ${url}`);
    },
  },
}));

import assessmentForm from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import clinicianForm from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingForm from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import screeningForm from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import { allElements } from "@/forms/engine/formDef";
import { evaluate } from "@/forms/engine/formState";
import { isVisible } from "@/forms/engine/ruleRunner";
import { bindEncounterCacheScope, clearEncounterCacheScope } from "@/api/encounters";
import type { MeResponse } from "@/auth/authContext";
import { BREAST_VISITS } from "./breastConcepts";
import { loadWomanCase, registryOf, ruleSubject, rulesDate, visitsOf } from "./womanCase";

const visit = (type: keyof typeof BREAST_VISITS, ID: string, on: string, observations: Record<string, unknown> = {}, reference: string | null = null) => ({
  ID,
  "Subject ID": "w1",
  Voided: false,
  "External ID": reference,
  "Encounter type": BREAST_VISITS[type].name,
  "Encounter date time": `2026-${on}T05:00:00.000Z`,
  "Earliest scheduled date": null,
  "Cancel date time": null,
  observations,
  audit: { "Last modified at": `2026-${on}T05:00:00.000Z` },
});
const referred = (caseId: string) => ({
  "PS Refer for breast care": "Yes",
  "Encounter ID": caseId,
  "PS Breast referral facility": { "Mammography Centre": "JSS Hospital", District: "Mysuru" },
});
const biopsyAdvised = { "PS Imaging performed": "Not performed", "PS Biopsy status": "Advised – not yet done" };

beforeEach(() => {
  server.types = Object.values(BREAST_VISITS).map((v) => v.name);
});

// LS020: at a site without the imaging visit every case failed with "Request failed with status code 500".
describe("a case at a site that lacks one of the four visits", () => {
  it("is not opened, and the visit that is missing is named", async () => {
    clearEncounterCacheScope();
    bindEncounterCacheScope({ organisationId: 1187, userUUID: "staging-user" } as MeResponse);
    server.types = [BREAST_VISITS.screening.name, BREAST_VISITS.assessment.name, BREAST_VISITS.clinician.name];
    server.visits = [visit("screening", "first", "11-01", referred("P1BCS001"))];
    server.forms = new Map();
    await expect(loadWomanCase("first")).rejects.toThrow('"Breast Imaging and Reports" is not set up in Avni for this organisation. Ask your administrator to add it.');
    clearEncounterCacheScope();
  });

  // 23 Dec 2026: "Try again" went on saying that it was missing until the page was reloaded.
  it("is opened at the next try once the visit was added", async () => {
    clearEncounterCacheScope();
    bindEncounterCacheScope({ organisationId: 1187, userUUID: "staging-user-2" } as MeResponse);
    const all = server.types;
    server.types = all.filter((name) => name !== BREAST_VISITS.imaging.name);
    server.visits = [visit("screening", "first", "11-01", referred("P1BCS001"))];
    server.forms = new Map<string, unknown>([
      [BREAST_VISITS.screening.formUuid, screeningForm],
      [BREAST_VISITS.assessment.formUuid, assessmentForm],
      [BREAST_VISITS.imaging.formUuid, imagingForm],
      [BREAST_VISITS.clinician.formUuid, clinicianForm],
    ]);
    await expect(loadWomanCase("first")).rejects.toThrow("not set up in Avni");
    server.types = all;
    expect((await loadWomanCase("first")).screening.ID).toBe("first");
    clearEncounterCacheScope();
  });
});

describe("a case of a woman who was screened and referred again", () => {
  beforeEach(() => {
    server.forms = new Map<string, unknown>([
      [BREAST_VISITS.screening.formUuid, screeningForm],
      [BREAST_VISITS.assessment.formUuid, assessmentForm],
      [BREAST_VISITS.imaging.formUuid, imagingForm],
      [BREAST_VISITS.clinician.formUuid, clinicianForm],
    ]);
    server.visits = [
      visit("screening", "first", "11-01", referred("P1BCS001")),
      visit("imaging", "imaging-1", "11-05", biopsyAdvised),
      visit("clinician", "review-1", "11-06"),
      visit("screening", "second", "12-01", referred("P1BCS002")),
      visit("imaging", "imaging-2", "12-05", { "PS Imaging performed": "Not performed" }, "breast-imaging-second"),
    ];
  });

  it("opens each case with its own forms", async () => {
    const [first, second] = [await loadWomanCase("first"), await loadWomanCase("second")];
    expect([first.submitted.imaging?.ID, first.submitted.clinician?.ID]).toEqual(["imaging-1", "review-1"]);
    expect([second.submitted.imaging?.ID, second.submitted.clinician]).toEqual(["imaging-2", null]);
    expect(first.newerScreening).toBe(true);
  });

  it("names the earlier case on the newer one until its biopsy has a result and it is marked complete", async () => {
    const named = async (id: string) => (await loadWomanCase(id)).earlier.map((e) => [e.screeningUuid, e.caseId, e.needs]);
    expect(await named("second")).toEqual([["first", "P1BCS001", "to_be_done"]]);
    expect(await named("first")).toEqual([]);
    server.visits[1] = visit("imaging", "imaging-1", "11-05", { ...biopsyAdvised, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" });
    expect(await named("second")).toEqual([["first", "P1BCS001", "to_close"]]);
    server.visits[2] = visit("clinician", "review-1", "11-06", { "PS Case status": "Completed" });
    expect(await named("second")).toEqual([]);
  });

  it("does not name an earlier case referred outside the user's area", async () => {
    server.visits[0] = visit("screening", "first", "11-01", { ...referred("P1BCS001"), "PS Breast referral facility": { "Mammography Centre": "KMCH" } });
    expect((await loadWomanCase("second")).earlier).toEqual([]);
  });

  // 22 Dec 2026: she was screened twice by mistake; once the second screening was deleted, every form filled for it vanished.
  it("shows the forms of a screening that was deleted on the case that is left", async () => {
    server.visits[3] = { ...server.visits[3], Voided: true };
    const shown = async () => {
      const first = await loadWomanCase("first");
      return [first.submitted.imaging?.ID, first.nextReferralAt];
    };
    expect(await shown()).toEqual(["imaging-1", null]); // this one waits for a biopsy
    server.visits[1] = { ...server.visits[1], Voided: true };
    expect(await shown()).toEqual(["imaging-2", null]);
  });

  // The Detailed assessment shows questions by "the latest answer in any visit": the later screening's answers would hide and clear the earlier case's.
  it("shows the form rules of the earlier case only the visits before her next referral", async () => {
    const seen = async (id: string) => {
      const woman = await loadWomanCase(id);
      return ruleSubject(woman, registryOf(woman)).earlier.map((v) => v.uuid).sort();
    };
    expect(await seen("first")).toEqual(["first", "imaging-1", "review-1"]);
    expect(await seen("second")).toEqual(["first", "imaging-1", "imaging-2", "review-1", "second"]);
  });

  // 22 Dec 2026: a screening date corrected to one after the forms hid every question that depends on the screening, and an update cleared them.
  it("shows the same questions once the screening's date was moved past the form's", async () => {
    const shown = async () => {
      const woman = await loadWomanCase("first");
      const form = woman.forms.assessment;
      const draft = { uuid: "a", encounterType: BREAST_VISITS.assessment.name, encounterDateTime: rulesDate(woman.screening, woman.submitted.assessment, new Date()) };
      const { statuses } = evaluate(form, {}, ruleSubject(woman, registryOf(woman)), draft);
      return allElements(form).filter((e) => isVisible(statuses, e)).map((e) => e.concept.name);
    };
    const screened = (on: string) => visit("screening", "first", on, { ...referred("P1BCS001"), "PS PCOS diagnosed": "Yes" });
    server.visits = [screened("11-01"), visit("assessment", "assessment-1", "11-03", {}, "breast-assessment-first")];
    const before = await shown();
    expect(before).toContain("PS PCOS medication");
    server.visits[0] = screened("11-20");
    expect(await shown()).toEqual(before);
  });
});

describe("visitsOf: her visits of one form, as Avni has them now", () => {
  it("leaves out a deleted visit, and visits of another type that Avni answers with", async () => {
    const [kept, deleted, other] = [visit("imaging", "kept", "12-05"), { ...visit("imaging", "deleted", "12-05"), Voided: true }, visit("clinician", "other", "12-05")];
    server.visits = [kept, deleted, { ...other, answersAs: BREAST_VISITS.imaging.name }];
    expect((await visitsOf("w1", "imaging")).map((v) => v.ID)).toEqual(["kept"]);
  });
});
