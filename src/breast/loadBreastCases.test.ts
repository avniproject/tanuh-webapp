import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A fake Avni: visits by type, answered the way /api/encounters answers (changed strictly after `lastModifiedDateTime`
// and before `now`, oldest change first, in pages), and a catchment of one hospital. No programme visits.
// Patients are answered the way /api/subject/{id} answers, with the ones deleted on the phone Voided (PE-412).
const { server, idb } = vi.hoisted(() => ({
  server: {
    visits: [] as Record<string, unknown>[],
    requests: [] as { url: string; type?: string; since?: string; size?: number }[],
    types: [] as string[],
    typesFail: false,
    deleted: new Set<string>(),
    unreadable: new Set<string>(),
  },
  idb: new Map<string, unknown>(),
}));
vi.mock("@/auth/httpClient", () => ({
  http: {
    get: async (url: string, options?: { params?: Record<string, string | number> }) => {
      const p = options?.params ?? {};
      server.requests.push({ url, type: p.encounterType as string, since: p.lastModifiedDateTime as string, size: p.size as number });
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
      if (url === "/web/encounterType/v2") {
        if (server.typesFail) throw new Error("Request failed with status code 503");
        return { data: server.types.map((name) => ({ name, uuid: name })) };
      }
      if (url.startsWith("/api/subject/")) {
        const id = url.slice("/api/subject/".length);
        if (server.unreadable.has(id)) throw new Error("Network Error");
        return { data: { ID: id, "Subject type": "Patient", Voided: server.deleted.has(id) } };
      }
      if (url !== "/api/encounters") return { data: { content: [], totalElements: 0, totalPages: 0, pageSize: 100 } };
      const from = Date.parse(p.lastModifiedDateTime as string);
      const to = Date.parse(p.now as string);
      const lm = (v: Record<string, unknown>) => Date.parse((v.audit as Record<string, string>)["Last modified at"]);
      const hits = server.visits
        // A type Avni does not know is answered with visits of every type.
        .filter((v) => (!server.types.includes(p.encounterType as string) || v["Encounter type"] === p.encounterType) && lm(v) > from && lm(v) < to)
        .sort((a, b) => lm(a) - lm(b));
      const size = Number(p.size);
      const page = Number(p.page);
      return {
        data: {
          content: structuredClone(hits.slice(page * size, page * size + size)),
          totalElements: hits.length,
          totalPages: Math.ceil(hits.length / size),
          pageSize: size,
        },
      };
    },
  },
}));
vi.mock("@/api/idbStore", () => ({
  idbGet: async (key: string) => structuredClone(idb.get(key)),
  idbSet: async (key: string, value: unknown) => void idb.set(key, structuredClone(value)),
  idbDel: async (key: string) => void idb.delete(key),
  idbUpdate: async (key: string, next: (current: unknown) => unknown) => {
    const value = next(structuredClone(idb.get(key)));
    if (value !== undefined) idb.set(key, structuredClone(value));
  },
}));

import { bindEncounterCacheScope, clearEncounterCacheScope, invalidateEncounterSweeps } from "@/api/encounters";
import { clearCatchmentCache } from "@/api/impl";
import { PATIENT_READ_MAX_AGE_MS, forgetSubjectReads } from "@/api/programList";
import type { MeResponse } from "@/auth/authContext";
import { BREAST_VISITS } from "./breastConcepts";
import { openCount } from "./breastList";
import { casesChanged, loadBreastCases, watchBreastCases, watchOpenCount } from "./loadBreastCases";

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
let ids = 0;
const visit = (
  type: keyof typeof BREAST_VISITS,
  subject: string,
  changedMinutesAgo: number,
  observations: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  ID: `${type}-${++ids}`,
  "Subject ID": subject,
  "Subject type": "Patient",
  Voided: false,
  "Encounter type": BREAST_VISITS[type].name,
  "Encounter date time": minutesAgo(changedMinutesAgo + 1),
  "Earliest scheduled date": null,
  "Max scheduled date": null,
  "Cancel date time": null,
  observations,
  audit: { "Created at": minutesAgo(changedMinutesAgo), "Created by": "worker", "Last modified at": minutesAgo(changedMinutesAgo), "Last modified by": "worker" },
  ...extra,
});
const referredToJss = (caseId: string) => ({
  "PS Refer for breast care": "Yes",
  "PS Any breast symptoms": "No",
  "PS Risk Class": "LOW RISK",
  "PS Age years": 45,
  "Encounter ID": caseId,
  "PS Breast referral facility": { "Mammography Centre": "JSS Hospital", District: "Mysuru" },
  "PS Breast photo": "https://s3/photo.jpg",
});
/** The same visit, changed now: what Avni answers with after someone saves it. */
const changed = (v: ReturnType<typeof visit>, patch: Record<string, unknown>) => ({
  ...v,
  ...patch,
  audit: { ...v.audit, "Last modified at": new Date().toISOString() },
});
const replace = (v: ReturnType<typeof visit>) => {
  server.visits = server.visits.map((x) => (x.ID === v.ID ? v : x));
};

const scope = { orgId: 1, userUuid: "u1" };
const signIn = (userUUID: string) => bindEncounterCacheScope({ organisationId: 1, userUUID } as unknown as MeResponse);
// The one-visit question "does this organisation have the imaging visit type?" is not a read of the list.
const visitReads = () => server.requests.filter((r) => r.url === "/api/encounters");

const begin = () => {
  idb.clear();
  server.visits = [];
  server.requests = [];
  server.types = Object.values(BREAST_VISITS).map((v) => v.name);
  server.typesFail = false;
  server.deleted.clear();
  server.unreadable.clear();
  vi.stubGlobal("window", { localStorage: { length: 0, key: () => null, getItem: () => null } });
  clearCatchmentCache();
  signIn("u1");
};
const end = () => {
  clearEncounterCacheScope();
  vi.unstubAllGlobals();
};

describe("the breast list, read from this browser's copy", () => {
  beforeEach(begin);
  afterEach(end);

  it("reads every visit on the first load, then only what changed, and shows each change", async () => {
    const s1 = visit("screening", "w1", 120, referredToJss("P1BCS001"));
    const s2 = visit("screening", "w2", 110, referredToJss("P2BCS001"));
    server.visits = [s1, s2];

    const first = await loadBreastCases(scope);
    expect(first.map((c) => [c.caseId, c.assessment, c.completed])).toEqual([
      ["P2BCS001", "not_started", false],
      ["P1BCS001", "not_started", false],
    ]);
    // every type from the start
    expect(visitReads().map((r) => r.since)).toEqual(Array(4).fill("2000-01-01T00:00:00.000Z"));

    // A detailed assessment saved on another machine: the list picks it up on its next read of the changes.
    server.visits.push(visit("assessment", "w1", 0, { "PS Assessment form status": "Submitted" }));
    invalidateEncounterSweeps();
    server.requests = [];
    const second = await loadBreastCases(scope);
    expect(second.find((c) => c.caseId === "P1BCS001")?.assessment).toBe("submitted");
    // Screenings are stored, so they are read only from the newest stored change (110 minutes ago) less five minutes.
    // A type with nothing stored yet is still read from the start, which costs nothing while it stays empty.
    const screeningSince = visitReads().find((r) => r.type === BREAST_VISITS.screening.name)?.since;
    expect(Math.abs(Date.parse(screeningSince!) - (Date.now() - 115 * 60_000))).toBeLessThan(5_000);
    const assessmentSince = visitReads().find((r) => r.type === BREAST_VISITS.assessment.name)?.since;
    expect(assessmentSince).toBe("2000-01-01T00:00:00.000Z");

    // The assessment is stored now, so the next read of it starts from its change too.
    invalidateEncounterSweeps();
    server.requests = [];
    await loadBreastCases(scope);
    const nextAssessmentSince = visitReads().find((r) => r.type === BREAST_VISITS.assessment.name)?.since;
    expect(Math.abs(Date.parse(nextAssessmentSince!) - (Date.now() - 5 * 60_000))).toBeLessThan(5_000);
  });

  it("moves a case marked complete elsewhere to Completed, and back when it is reopened", async () => {
    const s1 = visit("screening", "w1", 120, referredToJss("P1BCS001"));
    const c1 = visit("clinician", "w1", 60, { "PS Clinician form status": "Submitted", "PS Case status": "Open" });
    server.visits = [s1, c1];
    expect((await loadBreastCases(scope))[0].completed).toBe(false);

    const completed = changed(c1, { observations: { ...c1.observations, "PS Case status": "Completed" } });
    replace(completed);
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope))[0].completed).toBe(true);

    replace(changed(completed, { observations: { ...c1.observations, "PS Case status": "Open" } }));
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope))[0].completed).toBe(false);
  });

  it("drops a case whose screening is voided after it was stored", async () => {
    const s1 = visit("screening", "w1", 120, referredToJss("P1BCS001"));
    const s2 = visit("screening", "w2", 110, referredToJss("P2BCS001"));
    server.visits = [s1, s2];
    expect(await loadBreastCases(scope)).toHaveLength(2);

    replace(changed(s1, { Voided: true }));
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope)).map((c) => c.caseId)).toEqual(["P2BCS001"]);
  });

  it("counts a biopsy recorded later under Biopsy pending, and clears it once the result is in", async () => {
    const s1 = visit("screening", "w1", 120, referredToJss("P1BCS001"));
    const i1 = visit("imaging", "w1", 60, { "PS Imaging performed": "Not performed", "PS Imaging form status": "Submitted" });
    server.visits = [s1, i1];
    expect((await loadBreastCases(scope))[0].biopsyWait).toBeNull();

    const advised = changed(i1, { observations: { ...i1.observations, "PS Biopsy status": "Advised – not yet done" } });
    replace(advised);
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope))[0].biopsyWait).toBe("to_be_done");

    replace(changed(advised, { observations: { ...advised.observations, "PS Biopsy status": "Result available", "PS Biopsy result": "Benign" } }));
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope))[0].biopsyWait).toBeNull();
  });

  it("counts a biopsy the final diagnosis advises, from the copy as from Avni", async () => {
    server.visits = [
      visit("screening", "w1", 120, referredToJss("P1BCS001")),
      visit("imaging", "w1", 60, { "PS Imaging performed": "Not performed", "PS Biopsy status": "Not advised", "PS Imaging form status": "Submitted" }),
      visit("clinician", "w1", 50, { "PS Clinician form status": "Submitted", "PS Final diagnosis": "Suspicious – biopsy advised" }),
    ];
    expect((await loadBreastCases(scope))[0].biopsyWait).toBe("advised_in_review");
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope))[0].biopsyWait).toBe("advised_in_review");
  });

  it("reads nothing again within a minute of a load, unless something was saved", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    await loadBreastCases(scope);
    const reads = visitReads().length;
    await loadBreastCases(scope);
    expect(visitReads()).toHaveLength(reads);
    invalidateEncounterSweeps();
    await loadBreastCases(scope);
    expect(visitReads().length).toBeGreaterThan(reads);
  });

  it("keeps each sign-in's copy apart: another user reads everything for herself", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    await loadBreastCases(scope);
    clearEncounterCacheScope();
    signIn("u2");
    server.requests = [];
    expect(await loadBreastCases({ orgId: 1, userUuid: "u2" })).toHaveLength(1);
    expect(visitReads().map((r) => r.since)).toEqual(Array(4).fill("2000-01-01T00:00:00.000Z"));
    expect([...idb.keys()].filter((k) => k.includes(":1:u2:"))).toHaveLength(8);
  });

  it("stores only the answers the list reads: no photo leaves Avni for the browser's copy", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    await loadBreastCases(scope);
    const stored = JSON.stringify([...idb.values()]);
    expect(stored).toContain("P1BCS001");
    expect(stored).not.toContain("PS Breast photo");
  });

  it("shows nothing outside the user's area, from the copy as from Avni", async () => {
    server.visits = [
      visit("screening", "w1", 120, referredToJss("P1BCS001")),
      visit("screening", "w2", 110, { ...referredToJss("P2BCS001"), "PS Breast referral facility": { "Mammography Centre": "Other Hospital", District: "Mandya" } }),
    ];
    expect((await loadBreastCases(scope)).map((c) => c.caseId)).toEqual(["P1BCS001"]);
    invalidateEncounterSweeps();
    expect((await loadBreastCases(scope)).map((c) => c.caseId)).toEqual(["P1BCS001"]);
  });

  const typeReads = () => server.requests.filter((r) => r.url === "/web/encounterType/v2");

  it("reads and stores no visits of a type the organisation does not have, and asks for its types only once", async () => {
    clearEncounterCacheScope();
    signIn("staging-user"); // the answer is remembered per sign-in
    server.types = [BREAST_VISITS.screening.name, BREAST_VISITS.assessment.name];
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    const [only] = await loadBreastCases({ orgId: 1, userUuid: "staging-user" });
    expect([only.caseId, only.imaging]).toEqual(["P1BCS001", "not_started"]);
    invalidateEncounterSweeps();
    await loadBreastCases({ orgId: 1, userUuid: "staging-user" });
    expect(new Set(visitReads().map((r) => r.type))).toEqual(new Set(server.types));
    expect(typeReads()).toHaveLength(1);
    expect([...idb.keys()].some((k) => k.includes(BREAST_VISITS.imaging.name))).toBe(false);
  });

  // Tanuh staging: every breast visit sits inside a programme, so asking for one visit answered with none, which read as yes.
  it("does so where no visit of any type sits outside a programme", async () => {
    clearEncounterCacheScope();
    signIn("staging-user-2");
    server.types = [BREAST_VISITS.screening.name, BREAST_VISITS.assessment.name, BREAST_VISITS.clinician.name];
    server.visits = [];
    expect(await loadBreastCases({ orgId: 1, userUuid: "staging-user-2" })).toEqual([]);
    expect(visitReads().some((r) => r.type === BREAST_VISITS.imaging.name)).toBe(false);
  });

  it("fails when the types cannot be read, instead of showing every case without its imaging, and asks again on the next load", async () => {
    clearEncounterCacheScope();
    signIn("other-user");
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    server.typesFail = true;
    await expect(loadBreastCases({ orgId: 1, userUuid: "other-user" })).rejects.toThrow("503");
    server.typesFail = false;
    expect(await loadBreastCases({ orgId: 1, userUuid: "other-user" })).toHaveLength(1);
  });
});

// PE-412. A patient's read serves for five minutes (programList.ts), and the memo is module-level: each test starts when
// the reads of the one before are too old to use.
describe("a woman deleted on the phone", () => {
  let clock = 0;
  const later = (ms: number) => vi.setSystemTime((clock += ms));
  const patientUrls = () => server.requests.filter((r) => r.url.startsWith("/api/subject/")).map((r) => r.url);
  beforeEach(() => {
    clock = Math.max(clock, Date.now());
    vi.useFakeTimers({ toFake: ["Date"] });
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    begin();
  });
  afterEach(() => {
    end();
    vi.useRealTimers();
  });

  it("is left out, open or completed, and comes back once she is restored", async () => {
    server.visits = [
      visit("screening", "w1", 120, referredToJss("P1BCS001")),
      visit("screening", "w2", 110, referredToJss("P2BCS001")),
      visit("clinician", "w2", 60, { "PS Clinician form status": "Submitted", "PS Case status": "Completed" }),
      visit("screening", "w3", 100, referredToJss("P3BCS001")),
    ];
    server.deleted = new Set(["w1", "w2"]);
    const without = await loadBreastCases(scope);
    expect(without.map((c) => c.caseId)).toEqual(["P3BCS001"]);
    expect(openCount(without)).toBe(1);

    // Deleting or restoring a patient changes none of her visits, so she is read afresh even though the visits come
    // from this browser's copy.
    server.deleted.clear();
    later(PATIENT_READ_MAX_AGE_MS);
    const back = await loadBreastCases(scope);
    expect(back.map((c) => [c.caseId, c.completed])).toEqual([
      ["P3BCS001", false],
      ["P2BCS001", true],
      ["P1BCS001", false],
    ]);
    expect(openCount(back)).toBe(2);
  });

  // An open list loads itself twice a minute (PE-414): one request for each woman every time would add up.
  it("is asked for at most once in five minutes, however often an open list loads itself", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    await loadBreastCases(scope);
    server.deleted = new Set(["w1"]);
    for (let look = 0; look < 9; look++) {
      later(30_000);
      expect(await loadBreastCases(scope)).toHaveLength(1);
    }
    expect(patientUrls()).toHaveLength(1);
    later(30_000);
    expect(await loadBreastCases(scope)).toHaveLength(0);
    expect(patientUrls()).toHaveLength(2);
  });

  it("is asked for only when the user may see her", async () => {
    server.visits = [
      visit("screening", "w1", 120, referredToJss("P1BCS001")),
      visit("screening", "w2", 110, { ...referredToJss("P2BCS001"), "PS Breast referral facility": { "Mammography Centre": "Devanahalli MC", District: "Bengaluru Rural" } }),
    ];
    expect((await loadBreastCases(scope)).map((c) => c.caseId)).toEqual(["P1BCS001"]);
    expect(patientUrls()).toEqual(["/api/subject/w1"]);
  });

  it("lets the count beside the module's name go by the list's last read, so a page change reads no patient again", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    await loadBreastCases(scope);
    server.deleted = new Set(["w1"]);
    // An oral list's full read in between forgets the patient reads it shares with the breast list.
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    // The count follows the list's last read; the list's next load reads her afresh.
    expect(openCount(await loadBreastCases(scope, { freshPatients: false }))).toBe(1);
    expect(patientUrls()).toHaveLength(1);
    expect(await loadBreastCases(scope)).toHaveLength(0);
    expect(patientUrls()).toHaveLength(2);
    expect(openCount(await loadBreastCases(scope, { freshPatients: false }))).toBe(0);
    expect(patientUrls()).toHaveLength(2);
  });

  it("has the count loaded with the list, as on the list's own page, wait for the list's read and agree with it", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001")), visit("screening", "w2", 110, referredToJss("P2BCS001"))];
    await loadBreastCases(scope);
    server.deleted = new Set(["w1"]);
    later(PATIENT_READ_MAX_AGE_MS);
    const [list, count] = await Promise.all([loadBreastCases(scope), loadBreastCases(scope, { freshPatients: false })]);
    expect(list.map((c) => c.caseId)).toEqual(["P2BCS001"]);
    expect(openCount(count)).toBe(1);
  });

  it("has the count read, once, the woman of an open case the list has not read yet, and no completed case's", async () => {
    server.visits = [
      visit("screening", "h1", 120, referredToJss("P8BCS001")),
      visit("screening", "h2", 110, referredToJss("P9BCS001")),
      visit("clinician", "h2", 60, { "PS Clinician form status": "Submitted", "PS Case status": "Completed" }),
    ];
    server.deleted = new Set(["h1"]);
    expect(openCount(await loadBreastCases(scope, { freshPatients: false }))).toBe(0);
    expect(patientUrls()).toEqual(["/api/subject/h1"]);
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    await loadBreastCases(scope, { freshPatients: false });
    expect(patientUrls()).toEqual(["/api/subject/h1"]);
  });

  it("stays listed when her patient cannot be read", async () => {
    server.visits = [visit("screening", "w1", 120, referredToJss("P1BCS001"))];
    server.unreadable = new Set(["w1"]);
    expect((await loadBreastCases(scope)).map((c) => c.caseId)).toEqual(["P1BCS001"]);
  });
});

// 23 Dec 2026: pressing Back sends what is still waiting, and the list was read before that save was in. It then showed
// the case as it had been for up to half a minute, which reads as "the filter does not work".
describe("when the list is read again", () => {
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  beforeEach(() => {
    vi.useFakeTimers();
    doc.visibilityState = "visible";
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is at once when something of a case has gone into Avni from here, as long as it is watched and visible", () => {
    const refresh = vi.fn();
    const stop = watchBreastCases(refresh);
    casesChanged();
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.visibilityState = "hidden"; // it looks again as soon as it is seen
    casesChanged();
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    casesChanged();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  // Every save makes the reads stale, so a look twice a minute read four kinds of visit again and again while she typed.
  it("is seldom for the number beside the module's name while another page is open, and as often as the list on the list", () => {
    const [away, onList] = [vi.fn(), vi.fn()];
    const stops = [watchOpenCount(away, false), watchOpenCount(onList, true)];
    casesChanged();
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(4 * 60_000);
    expect(away).not.toHaveBeenCalled();
    expect(onList).toHaveBeenCalledTimes(2 + 8);
    vi.advanceTimersByTime(60_000);
    expect(away).toHaveBeenCalledTimes(1);
    doc.visibilityState = "hidden";
    vi.advanceTimersByTime(10 * 60_000);
    expect(away).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    stops.forEach((stop) => stop());
    vi.advanceTimersByTime(10 * 60_000);
    expect(away).toHaveBeenCalledTimes(1);
  });
});
