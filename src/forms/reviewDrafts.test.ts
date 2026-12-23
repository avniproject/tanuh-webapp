import { describe, expect, it } from "vitest";
import { clearReviewDrafts, keepReviewDraft, loadReviewDraft, ownReviewDrafts, reviewDraftKey, reviewGivenBack, unsentReviews } from "./reviewDrafts";
import { emptyForm } from "./reviewPhotos";

function fakeStorage(entries: Record<string, string>) {
  const m = new Map(Object.entries(entries));
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

// FW11: a review's unsent answers are kept per case for the session; they are not the next clinician's to see.
describe("review drafts", () => {
  it("are keyed by the review, or by the screening on a case page", () => {
    expect(reviewDraftKey({ encounterUuid: "r1" })).toBe("review-form:r1");
    expect(reviewDraftKey({ screeningUuid: "s1" })).toBe("review-form:case:s1");
  });

  it("come back as they were filled in, those kept before the case was noted beside them too", () => {
    const s = fakeStorage({});
    const form = { ...emptyForm, photoVerdicts: { 1: "Suspicious" }, notes: "Ulcer." };
    keepReviewDraft(s, "review-form:r1", form, "P1OCS001");
    expect(loadReviewDraft(s, "review-form:r1")).toEqual(form);
    s.setItem("review-form:r2", JSON.stringify(form));
    expect(loadReviewDraft(s, "review-form:r2")).toEqual(form);
    s.setItem("review-form:r3", "{not json");
    expect([loadReviewDraft(s, "review-form:r3"), loadReviewDraft(s, "review-form:r4")]).toEqual([null, null]);
  });

  // 23 Dec 2026: signing out asked to submit a case that had been released, and its link opened a page that says "Waiting".
  it("are not asked about once their case went back to the queue, until it is taken again: they are still there then", () => {
    const s = fakeStorage({});
    const form = { ...emptyForm, notes: "Ulcer." };
    keepReviewDraft(s, "review-form:r1", form, "P1OCS001");
    const asked = [{ path: "/oral-cancer-screening/review/r1", caseId: "P1OCS001" }];
    expect(unsentReviews(s)).toEqual(asked);
    reviewGivenBack(s, "review-form:r1");
    expect(unsentReviews(s)).toEqual([]);
    expect(loadReviewDraft(s, "review-form:r1")).toEqual(form);
    keepReviewDraft(s, "review-form:r1", form, "P1OCS001");
    expect(unsentReviews(s)).toEqual(asked);
    reviewGivenBack(s, "review-form:r2"); // nothing was filled in there
    expect([...s.m.keys()]).toEqual(["review-form:r1"]);
    expect(() => reviewGivenBack({ ...s, setItem: () => { throw new Error("QuotaExceededError"); } }, "review-form:r1")).not.toThrow();
  });

  it("are all cleared on sign-out, and nothing else is", () => {
    const s = fakeStorage({
      "review-form:r1": "{}",
      "review-form:case:s1": "{}",
      "list-state:1071:u1": "{}",
      other: "x",
    });
    clearReviewDrafts(s);
    expect([...s.m.keys()]).toEqual(["list-state:1071:u1", "other"]);
  });

  // SF005: the tab passes to a colleague who signs in to the browser, without a sign-out in it.
  it("stay with their writer over a reload, and go when the tab is somebody else's", () => {
    const s = fakeStorage({ "review-form:r1": "{}" }); // begun before it was noted whose the tab is
    const drafts = () => [...s.m.keys()].filter((k) => k.startsWith("review-form:"));
    ownReviewDrafts(s, "u1");
    s.setItem("review-form:case:s1", "{}");
    ownReviewDrafts(s, "u1");
    expect(drafts()).toEqual(["review-form:r1", "review-form:case:s1"]);
    ownReviewDrafts(s, "u2");
    expect(drafts()).toEqual([]);
    expect(() => ownReviewDrafts({ ...s, setItem: () => { throw new Error("QuotaExceededError"); } }, "u3")).not.toThrow();
  });

  it("does not stop sign-out when storage cannot be read", () => {
    const broken = {
      key: () => {
        throw new Error("SecurityError");
      },
      removeItem: () => {},
      length: 1,
    };
    expect(() => clearReviewDrafts(broken)).not.toThrow();
  });
});
