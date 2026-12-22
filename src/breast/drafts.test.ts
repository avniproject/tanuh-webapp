import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import {
  clearDrafts,
  deleteDraft,
  draftMark,
  draftMarks,
  keptDrafts,
  loadDraft,
  restorableDraft,
  sameAnswers,
  saveDraft,
  type DraftScope,
} from "./drafts";
import { versionOf } from "./version";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, v),
  };
}
const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const other: DraftScope = { orgId: 1071, userUuid: "dr-b" };

describe("drafts", () => {
  it("gives back what was saved for that screening and form", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1", c2: 4 });
    expect(loadDraft(s, me, "scr-1", "assessment")?.answers).toEqual({ c1: "a1", c2: 4 });
    expect(loadDraft(s, me, "scr-1", "clinician")).toBeNull();
    expect(loadDraft(s, me, "scr-2", "assessment")).toBeNull();
  });

  it("keeps one clinician's drafts from another on the same browser", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    expect(loadDraft(s, other, "scr-1", "assessment")).toBeNull();
    expect(draftMarks(s, other).size).toBe(0);
  });

  it("lists the drafts for the worklist", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    saveDraft(s, me, "scr-2", "clinician", { c1: "a1" });
    expect([...draftMarks(s, me)].sort()).toEqual(["scr-1|assessment", "scr-2|clinician"]);
  });

  it("gives the worklist each draft with the saved version it was begun from", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    saveDraft(s, me, "scr-2", "imaging", { c1: "a1" }, "2026-12-07T10:00:00.000Z");
    saveDraft(s, other, "scr-3", "imaging", { c1: "a1" });
    s.setItem("breast-draft|1071|dr-a|scr-4|imaging", "{not json");
    const kept = keptDrafts(s, me);
    expect([...kept.keys()].sort()).toEqual([draftMark("scr-1", "assessment"), draftMark("scr-2", "imaging")]);
    expect(kept.get(draftMark("scr-1", "assessment"))?.basedOn).toBeNull();
    expect(kept.get(draftMark("scr-2", "imaging"))?.basedOn).toBe("2026-12-07T10:00:00.000Z");
  });

  it("does not keep an empty draft", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    saveDraft(s, me, "scr-1", "assessment", { c1: "", c2: [], c3: undefined });
    expect(loadDraft(s, me, "scr-1", "assessment")).toBeNull();
  });

  it("forgets a draft once the form is submitted, and on sign-out only the clinician's own", () => {
    const s = memoryStorage();
    s.setItem("unrelated", "kept");
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    saveDraft(s, me, "scr-2", "assessment", { c1: "a1" });
    saveDraft(s, other, "scr-1", "assessment", { c1: "a1" });
    deleteDraft(s, me, "scr-1", "assessment");
    expect(loadDraft(s, me, "scr-1", "assessment")).toBeNull();
    expect(loadDraft(s, me, "scr-2", "assessment")).not.toBeNull();
    clearDrafts(s, me);
    expect(draftMarks(s, me).size).toBe(0);
    expect(draftMarks(s, other).size).toBe(1);
    expect(s.getItem("unrelated")).toBe("kept");
  });

  it("says whether the draft was really kept, so the screen never claims a save that failed", () => {
    const s = memoryStorage();
    expect(saveDraft(s, me, "scr-1", "assessment", { c1: "a1" })).toBe(true);
    const full: Storage = { ...s, setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(saveDraft(full, me, "scr-1", "assessment", { c1: "a2" })).toBe(false);
  });

  it("treats a damaged entry as no draft", () => {
    const s = memoryStorage();
    saveDraft(s, me, "scr-1", "assessment", { c1: "a1" });
    s.setItem(s.key(0)!, "{not json");
    expect(loadDraft(s, me, "scr-1", "assessment")).toBeNull();
  });
});

describe("a browser copy of a saved form", () => {
  const me: DraftScope = { orgId: 1071, userUuid: "u-1" };
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), key: () => null, length: 0, clear: () => m.clear() } as unknown as Storage;
  };

  it("remembers which saved version it was based on", () => {
    const s = store();
    saveDraft(s, me, "scr-1", "imaging", { c1: "a1" }, "2026-12-07T10:00:00.000Z");
    expect(loadDraft(s, me, "scr-1", "imaging")?.basedOn).toBe("2026-12-07T10:00:00.000Z");
  });

  const saved = (type: string, lastModified: string, observations: Record<string, unknown> = {}) =>
    ({
      ID: "v",
      "Encounter type": type,
      "Encounter date time": "2026-12-07T09:00:00.000Z",
      observations,
      audit: { "Last modified at": lastModified },
    }) as unknown as EncounterApiResponse;

  it("is restored when nobody has saved the form since it was begun, and not otherwise", () => {
    const imaging = (lastModified: string) => saved("Breast Imaging and Reports", lastModified);
    const kept = { answers: { c1: "a1" }, savedAt: "2026-12-07T10:05:00.000Z", basedOn: "2026-12-07T10:00:00.000Z" };
    expect(restorableDraft(kept, imaging("2026-12-07T10:00:00.000Z"))).toBe(kept);
    expect(restorableDraft(kept, imaging("2026-12-07T10:06:00.000Z"))).toBeNull(); // a colleague saved after
    expect(restorableDraft({ ...kept, basedOn: undefined }, imaging("2026-12-07T10:00:00.000Z"))).toBeNull(); // kept before this rule
    expect(restorableDraft({ ...kept, basedOn: null }, imaging("2026-12-07T10:00:00.000Z"))).toBeNull(); // begun before the first save
    const fresh = { ...kept, basedOn: null }; // begun on a form never saved
    expect(restorableDraft(fresh, null)).toBe(fresh);
    expect(restorableDraft(null, null)).toBeNull();
  });

  // 22 Dec 2026: an imaging update that opened a completed case wrote on the review, and changes to the review not yet sent were dropped unseen.
  it("of a review, outlives the case's status being written on it, and not a colleague's change", () => {
    const review = (lastModified: string, more: Record<string, unknown> = {}) =>
      saved("Breast Clinician Assessment", lastModified, { "PS Final diagnosis": "Benign", "PS Case status": "Completed", ...more });
    const kept = { answers: { c1: "a1" }, savedAt: "2026-12-07T10:05:00.000Z", basedOn: versionOf(review("2026-12-07T10:00:00.000Z")) };
    expect(restorableDraft(kept, review("2026-12-07T10:06:00.000Z", { "PS Case status": "Open" }))).toBe(kept);
    expect(restorableDraft(kept, review("2026-12-07T10:06:00.000Z", { "PS Final diagnosis": "Cancer confirmed" }))).toBeNull();
    // Kept by the build before this one, which marked a review by the time it was last saved.
    const older = { ...kept, basedOn: "2026-12-07T10:00:00.000Z" };
    expect(restorableDraft(older, review("2026-12-07T10:00:00.000Z"))).toBe(older);
    expect(restorableDraft(older, review("2026-12-07T10:06:00.000Z"))).toBeNull();
  });

  it("does not show a copy of a saved form once that form is gone", () => {
    // Begun on a saved form that was then voided: nothing it was based on exists any more.
    const kept = { answers: { a: "x" }, savedAt: "2026-12-07T10:05:00.000Z", basedOn: "2026-12-07T10:00:00.000Z" };
    expect(restorableDraft(kept, null)).toBeNull();
  });
});

describe("sameAnswers", () => {
  it("is true when only the order, or empty against missing, differs", () => {
    expect(sameAnswers({ a: "x", b: ["1", "2"] }, { b: ["1", "2"], a: "x" })).toBe(true);
    expect(sameAnswers({ a: "x", c: undefined, e: "", f: [] }, { a: "x" })).toBe(true);
  });

  it("is false when any answer differs", () => {
    expect(sameAnswers({ a: "x" }, { a: "y" })).toBe(false);
    expect(sameAnswers({ a: "x", b: "1" }, { a: "x" })).toBe(false);
    expect(sameAnswers({ b: ["1", "2"] }, { b: ["2", "1"] })).toBe(false);
  });
});
