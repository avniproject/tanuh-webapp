import { beforeEach, describe, expect, it, vi } from "vitest";

// A fake Avni: one woman's visits, her forms and a catchment of one hospital.
const { server } = vi.hoisted(() => ({ server: { visits: [] as Record<string, unknown>[], forms: new Map<string, unknown>() } }));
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
      if (url.startsWith("/web/form/")) return { data: server.forms.get(last) };
      if (url.startsWith("/api/subject/")) return { data: { ID: last, observations: {} } };
      if (url.startsWith("/api/encounter/")) return { data: server.visits.find((v) => v.ID === last) };
      if (url === "/api/encounters") {
        return { data: { content: server.visits.filter((v) => v["Encounter type"] === p.encounterType && v["Subject ID"] === p.subjectId) } };
      }
      throw new Error(`not faked: ${url}`);
    },
  },
}));

import assessmentForm from "@/forms/engine/__fixtures__/breast-cancer-risk-assessment-form.json";
import clinicianForm from "@/forms/engine/__fixtures__/breast-clinician-assessment-form.json";
import imagingForm from "@/forms/engine/__fixtures__/breast-imaging-and-reports-form.json";
import screeningForm from "@/forms/engine/__fixtures__/breast-cancer-screening-questionnaire.json";
import { BREAST_VISITS } from "./breastConcepts";
import { loadWomanCase, registryOf, ruleSubject } from "./womanCase";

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

  it("names the earlier case on the newer one while its biopsy is awaited", async () => {
    expect((await loadWomanCase("second")).earlierBiopsy).toMatchObject({ screeningUuid: "first", caseId: "P1BCS001", wait: "to_be_done" });
    expect((await loadWomanCase("first")).earlierBiopsy).toBeNull();
    server.visits[1] = visit("imaging", "imaging-1", "11-05", { ...biopsyAdvised, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" });
    expect((await loadWomanCase("second")).earlierBiopsy).toBeNull();
  });

  it("does not name an earlier case referred outside the user's area", async () => {
    server.visits[0] = visit("screening", "first", "11-01", { ...referred("P1BCS001"), "PS Breast referral facility": { "Mammography Centre": "KMCH" } });
    expect((await loadWomanCase("second")).earlierBiopsy).toBeNull();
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
});
