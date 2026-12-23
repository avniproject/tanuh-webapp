import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SubjectApiResponse } from "./types";
import { STORE_REQUEST_TIMEOUT_MS } from "./encounters";

const { getSubject } = vi.hoisted(() => ({ getSubject: vi.fn() }));
vi.mock("./subjects", () => ({ getSubject: (...args: unknown[]) => getSubject(...args) }));
const { sweep } = vi.hoisted(() => ({ sweep: vi.fn() }));
vi.mock("./encounters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./encounters")>()),
  sweepProgramEncounters: (...args: unknown[]) => sweep(...args),
}));
import { PATIENT_READ_MAX_AGE_MS, forgetSubjectReads, getProgramEncountersWithLocation, readSubjects, subjectOnce } from "./programList";

const patient = (Voided: boolean) => ({ ID: "p1", Voided }) as unknown as SubjectApiResponse;
const deferred = () => {
  let resolve!: (v: SubjectApiResponse) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<SubjectApiResponse>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

// The memo is module-level and every test reads p1, so each starts when the reads of the one before are too old to use.
let clock = Date.now();
const later = (ms: number) => vi.setSystemTime((clock += ms));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  later(PATIENT_READ_MAX_AGE_MS);
  forgetSubjectReads();
  getSubject.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

// PE-412: a patient is read once per full read, and afresh on a later one.
describe("readSubjects", () => {
  it("reads a patient once within one full read", async () => {
    getSubject.mockResolvedValue(patient(false));
    await readSubjects(["p1"]);
    await readSubjects(["p1"]);
    expect(getSubject).toHaveBeenCalledTimes(1);
  });

  // A read kept in flight across full reads must not hang every later one (PE-412 review).
  it("gives up on a patient read the server never answers, so the next read asks again", async () => {
    vi.useRealTimers(); // only the date is faked otherwise
    vi.useFakeTimers();
    try {
      getSubject.mockReturnValueOnce(new Promise(() => {}));
      subjectOnce("p1").catch(() => {});
      await vi.advanceTimersByTimeAsync(STORE_REQUEST_TIMEOUT_MS);
      getSubject.mockResolvedValueOnce(patient(true));
      const again = subjectOnce("p1");
      await vi.advanceTimersByTimeAsync(0); // the limiter starts a read a tick later
      expect(getSubject).toHaveBeenCalledTimes(2);
      expect((await again).Voided).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // 23 Dec 2026: every tile and every tab of the oral lists is a full read, so each click asked for every patient again.
  it("does not read a patient again for a full read that follows soon after", async () => {
    getSubject.mockResolvedValue(patient(false));
    await readSubjects(["p1"]);
    later(PATIENT_READ_MAX_AGE_MS - 1);
    forgetSubjectReads();
    await readSubjects(["p1"]);
    expect(getSubject).toHaveBeenCalledTimes(1);
  });

  it("reads a patient again for a full read after that, and sees them deleted", async () => {
    getSubject.mockResolvedValueOnce(patient(false));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(false);
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    getSubject.mockResolvedValueOnce(patient(true));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(true);
    expect(getSubject).toHaveBeenCalledTimes(2);
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    getSubject.mockResolvedValueOnce(patient(false));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(false);
  });

  it("a read still in flight when the reads are forgotten is shared by the next full read", async () => {
    const r = deferred();
    getSubject.mockReturnValueOnce(r.promise);
    const first = subjectOnce("p1");
    later(PATIENT_READ_MAX_AGE_MS);
    forgetSubjectReads();
    const second = subjectOnce("p1");
    await vi.waitFor(() => expect(getSubject).toHaveBeenCalled());
    r.resolve(patient(true));
    expect(await first).toBe(await second);
    expect(getSubject).toHaveBeenCalledTimes(1);
  });

  it("a read in flight when forgotten that then fails is dropped, and the next read asks again", async () => {
    const r = deferred();
    getSubject.mockReturnValueOnce(r.promise);
    const first = readSubjects(["p1"]);
    forgetSubjectReads();
    r.reject(new Error("cut short"));
    expect((await first).get("p1")).toBeNull();
    getSubject.mockResolvedValueOnce(patient(true));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(true);
    expect(getSubject).toHaveBeenCalledTimes(2);
  });
});

// PE-412: programme reviews of a deleted patient are left out, booked and completed alike.
describe("getProgramEncountersWithLocation", () => {
  const TYPE = "Clinician Review Form";
  const booked = (id: string, subject: string) => ({
    ID: id, "Subject ID": subject, "Encounter type": TYPE, Voided: false,
    "Encounter date time": null, "Cancel date time": null, "Earliest scheduled date": "2026-12-01",
  });
  const done = (id: string, subject: string) => ({ ...booked(id, subject), "Encounter date time": "2026-12-02" });
  const patients = (reads: Record<string, boolean | Error>) =>
    getSubject.mockImplementation(async (id: string) => {
      const r = reads[id];
      if (r instanceof Error) throw r;
      return { ID: id, Voided: r } as unknown as SubjectApiResponse;
    });

  it("leaves out the booked review of a deleted patient", async () => {
    sweep.mockResolvedValue([booked("e1", "p1"), booked("e2", "p2")]);
    patients({ p1: false, p2: true });
    const { rows, unchecked } = await getProgramEncountersWithLocation({ encounterType: TYPE, status: "scheduled" });
    expect(rows.map((r) => r.encounterUuid)).toEqual(["e1"]);
    expect(unchecked.size).toBe(0);
  });

  it("leaves out the completed review of a deleted patient", async () => {
    sweep.mockResolvedValue([done("e1", "p1"), done("e2", "p2")]);
    patients({ p1: false, p2: true });
    const { rows } = await getProgramEncountersWithLocation({ encounterType: TYPE, status: "completed" });
    expect(rows.map((r) => r.encounterUuid)).toEqual(["e1"]);
  });

  it("keeps a review whose patient could not be read, unmarked", async () => {
    sweep.mockResolvedValue([booked("e1", "p1"), booked("e3", "p3")]);
    patients({ p1: false, p3: new Error("down") });
    const { rows } = await getProgramEncountersWithLocation({ encounterType: TYPE, status: "scheduled" });
    expect(rows.map((r) => [r.encounterUuid, r.subject.voided])).toEqual([["e1", false], ["e3", false]]);
  });
});
