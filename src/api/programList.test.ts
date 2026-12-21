import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubjectApiResponse } from "./types";

const { getSubject } = vi.hoisted(() => ({ getSubject: vi.fn() }));
vi.mock("./subjects", () => ({ getSubject: (...args: unknown[]) => getSubject(...args) }));
import { forgetSubjectReads, readSubjects } from "./programList";

const patient = (Voided: boolean) => ({ ID: "p1", Voided }) as unknown as SubjectApiResponse;
const deferred = () => {
  let resolve!: (v: SubjectApiResponse) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<SubjectApiResponse>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

// The memo is module-level and every test reads p1.
beforeEach(() => {
  forgetSubjectReads();
  getSubject.mockReset();
});

// PE-412: a patient is read once per full read, and afresh on the next.
describe("readSubjects", () => {
  it("reads a patient once within one full read", async () => {
    getSubject.mockResolvedValue(patient(false));
    await readSubjects(["p1"]);
    await readSubjects(["p1"]);
    expect(getSubject).toHaveBeenCalledTimes(1);
  });

  it("reads a patient again after forgetSubjectReads, and sees them deleted", async () => {
    getSubject.mockResolvedValueOnce(patient(false));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(false);
    forgetSubjectReads();
    getSubject.mockResolvedValueOnce(patient(true));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(true);
    expect(getSubject).toHaveBeenCalledTimes(2);
    forgetSubjectReads();
    getSubject.mockResolvedValueOnce(patient(false));
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(false);
  });

  it("an older read that fails after the reads are forgotten does not drop the newer one", async () => {
    const r1 = deferred();
    const r2 = deferred();
    getSubject.mockReturnValueOnce(r1.promise).mockReturnValueOnce(r2.promise);
    const first = readSubjects(["p1"]);
    forgetSubjectReads();
    const second = readSubjects(["p1"]);
    await vi.waitFor(() => expect(getSubject).toHaveBeenCalledTimes(2));
    r2.resolve(patient(true));
    r1.reject(new Error("cut short"));
    expect((await first).get("p1")).toBeNull();
    expect((await second).get("p1")?.Voided).toBe(true);
    expect((await readSubjects(["p1"])).get("p1")?.Voided).toBe(true);
    expect(getSubject).toHaveBeenCalledTimes(2);
  });
});
