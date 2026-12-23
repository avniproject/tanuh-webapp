import { describe, expect, it } from "vitest";
import { memoryStorage } from "@/breast/__fixtures__/memoryStorage";
import { asideMarks, setAside } from "@/breast/asideStore";
import { draftMarks, markSent, saveDraft, type DraftScope } from "@/breast/drafts";
import type { Answers } from "@/forms/engine/answers";
import { keepReviewDraft, reviewDraftKey } from "@/forms/reviewDrafts";
import { emptyForm } from "@/forms/reviewPhotos";
import type { MeResponse } from "./authContext";
import { forgetUnsentWork, unsentWork } from "./unsentWork";

const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const user = (...groups: string[]): MeResponse => ({
  userUUID: "dr-a",
  username: "dr.a@tanuh",
  name: "Dr A",
  organisationId: 1071,
  myUserGroups: groups.map((groupName) => ({ uuid: groupName, groupUuid: groupName, groupName, voided: false })),
});
const both = user("Oral Cancer Clinician", "Breast Cancer Clinician");
const subject = (screening: string) => `/breast-cancer-screening/subject/${screening}`;

// SF011: "2 forms have unsaved changes" left her to open every case to find them.
describe("what signing out would delete", () => {
  it("is named by case and form, with what saves it, for each breast form of this user", () => {
    const local = memoryStorage();
    saveDraft(local, me, "s1", "imaging", { q: 1 }, null, { caseId: "P1BCS001", update: false });
    saveDraft(local, me, "s2", "assessment", { q: 1 }, "v1", { caseId: "P2BCS001", update: true });
    saveDraft(local, me, "s3", "clinician", { q: 1 }, null, { caseId: "P3BCS001", update: false });
    saveDraft(local, { orgId: 1071, userUuid: "dr-b" }, "s4", "imaging", { q: 1 }, null, { caseId: "P4BCS001", update: false });
    expect(unsentWork(local, memoryStorage(), both)).toEqual([
      // Most are saved by themselves once they are open. One that Avni refused, or that has a result under a question no longer asked, is not.
      { title: "Case P1BCS001 · Imaging & reports", how: "is not all in Avni: open it, and submit it if it does not save by itself", path: subject("s1") },
      { title: "Case P2BCS001 · Detailed assessment", how: "needs Update", path: subject("s2") },
      // Submit is held until then, so "needs its submit" alone sent her to a button she could not press. Whether they are in is not known here.
      { title: "Case P3BCS001 · Clinician review", how: "needs its submit (imaging results have to be in first)", path: subject("s3") },
    ]);
  });

  it("is a half-done oral review as well, once something was filled in", () => {
    const tab = memoryStorage();
    keepReviewDraft(tab, reviewDraftKey({ encounterUuid: "r1" }), { ...emptyForm, photoVerdicts: { 1: "Suspicious" } }, "P1OCS001");
    keepReviewDraft(tab, reviewDraftKey({ screeningUuid: "c1" }), { ...emptyForm, notes: "Ulcer, left side." }, undefined);
    keepReviewDraft(tab, reviewDraftKey({ encounterUuid: "r2" }), { ...emptyForm, photoQuality: { 1: "Yes" }, notes: " " }, "P2OCS001");
    expect(unsentWork(memoryStorage(), tab, both)).toEqual([
      { title: "Case P1OCS001 · Oral review", how: "needs its submit", path: "/oral-cancer-screening/review/r1" },
      { title: "A case · Oral review", how: "needs its submit", path: "/oral-cancer-screening/case/c1" },
    ]);
  });

  it("still lists a copy kept before its case was recorded, and one that only says what was sent without an answer", () => {
    const local = memoryStorage();
    saveDraft(local, me, "s1", "imaging", { q: 1 });
    markSent(local, me, "s2", "clinician", null, { answers: { q: 1 }, observations: { q: 1 } }, { caseId: "P2BCS001", update: false });
    expect(unsentWork(local, memoryStorage(), both).map((u) => u.title)).toEqual(["A case · Imaging & reports", "Case P2BCS001 · Clinician review"]);
  });

  it("is also what somebody else's save kept out of Avni, for as long as it waits in the case", () => {
    const local = memoryStorage();
    setAside(local, me, "s1", "imaging", { answers: { q: 1 }, savedAt: "2026-12-22T08:20:00.000Z", caseId: "P1BCS001" }, null);
    // Named once, though the page that is still open on it keeps a copy of the form as well: that one is not saved by itself any more.
    for (const changed of [["q"], undefined]) {
      saveDraft(local, me, "s1", "imaging", { q: 1 }, "v1", { caseId: "P1BCS001", update: false, changed });
      expect(unsentWork(local, memoryStorage(), both)).toEqual([
        { title: "Case P1BCS001 · Imaging & reports", how: "has answers that were not saved; the form lists them once it is opened again", path: subject("s1") },
      ]);
    }
    forgetUnsentWork(local, memoryStorage(), user());
    expect(asideMarks(local, me).size).toBe(1);
    forgetUnsentWork(local, memoryStorage(), both);
    expect(asideMarks(local, me).size).toBe(0);
  });

  // 23 Dec 2026: a BI-RADS just changed on a submitted form was not named, as older answers had been waiting beside it for a week.
  it("is named twice when a form has changes to send, and older answers that were kept out", () => {
    const outOf = (changed: string[], answers: Record<string, unknown>, sent = false) => {
      const local = memoryStorage();
      setAside(local, me, "s1", "imaging", { answers: { q: 1 }, savedAt: "2026-12-16T08:20:00.000Z", caseId: "P1BCS001" }, null);
      if (sent) markSent(local, me, "s1", "imaging", "v2", { answers: { q: 2 }, observations: {} });
      saveDraft(local, me, "s1", "imaging", answers as Answers, "v2", { caseId: "P1BCS001", update: true, changed });
      return unsentWork(local, memoryStorage(), both).map((u) => u.how);
    };
    const bothLines = ["needs Update", "has answers that were not saved; the form lists them once it is opened again"];
    expect(outOf(["birads"], { q: 2, birads: "5" })).toEqual(bothLines);
    expect(outOf(["q", "birads"], { q: 1, birads: "5" })).toEqual(bothLines);
    expect(outOf(["q"], { q: 3 })).toEqual(bothLines); // the same question, answered otherwise since
    expect(outOf([], { q: 2 }, true)).toEqual(bothLines); // nothing is changed any more, but an update got no answer
  });

  it("goes with the sign-out, another user's forms do not", () => {
    const [local, tab] = [memoryStorage(), memoryStorage()];
    const other: DraftScope = { orgId: 1071, userUuid: "dr-b" };
    saveDraft(local, me, "s1", "imaging", { q: 1 });
    saveDraft(local, other, "s1", "imaging", { q: 1 });
    keepReviewDraft(tab, reviewDraftKey({ encounterUuid: "r1" }), { ...emptyForm, notes: "Ulcer." }, "P1OCS001");
    forgetUnsentWork(local, tab, both);
    expect(unsentWork(local, tab, both)).toEqual([]);
    expect(draftMarks(local, other).size).toBe(1);
  });

  it("leaves out breast forms the user cannot open any more, and signing out keeps them for the day they can", () => {
    const [local, tab] = [memoryStorage(), memoryStorage()];
    saveDraft(local, me, "s1", "imaging", { q: 1 });
    keepReviewDraft(tab, reviewDraftKey({ encounterUuid: "r1" }), { ...emptyForm, notes: "Ulcer." }, "P1OCS001");
    expect(unsentWork(local, tab, user("Physician")).map((u) => u.title)).toEqual(["Case P1OCS001 · Oral review"]);
    expect(unsentWork(local, tab, user())).toEqual([]);
    forgetUnsentWork(local, tab, user());
    // The tab's reviews are kept for no user in particular, so they never wait for the next one.
    expect(unsentWork(local, tab, both).map((u) => u.title)).toEqual(["A case · Imaging & reports"]);
  });

  it("does not stop signing out when the browser's storage cannot be read", () => {
    const broken = new Proxy({} as Storage, {
      get: () => {
        throw new Error("SecurityError");
      },
    });
    expect(unsentWork(broken, broken, both)).toEqual([]);
    expect(() => forgetUnsentWork(broken, broken, both)).not.toThrow();
  });
});
