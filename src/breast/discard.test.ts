import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { SIGN_IN_ENDED, SignInEnded } from "@/auth/signInEnded";
import { answered, fakeAvni, lostReply, turnedAway } from "./__fixtures__/fakeAvni";
import { made } from "./__fixtures__/womanCase";
import { formVisitFor } from "./breastList";
import { discardChanges, discardDraft, discardQuestion } from "./discard";

const screening = made("screening", "s", "2026-12-01T05:00:00.000Z", { "PS Refer for breast care": "Yes" });
const on = "2026-12-02T05:00:00.000Z";
const draft = (more: Partial<EncounterApiResponse> = {}): EncounterApiResponse => ({
  ...made("imaging", "i", on, { "Encounter ID": "P7BIR001", "PS Imaging form status": "Draft", "PS Imaging performed": "Mammogram", "PS Biopsy result": ["Benign"] }),
  "External ID": "breast-imaging-s",
  ...more,
});
const discard = (avni: ReturnType<typeof fakeAvni>, opened: EncounterApiResponse | null = draft(), more = {}) =>
  discardDraft({ formKey: "imaging", screening, screenings: [screening], saved: opened, me: "dr.one", ...more }, avni);
const found = (avni: ReturnType<typeof fakeAvni>) => formVisitFor(screening, avni.held, [screening]);

describe("discarding a draft that is in Avni", () => {
  it("takes every answer off the visit but its number and status, and leaves it no case's form", async () => {
    const avni = fakeAvni([draft()]);
    expect(await discard(avni)).toEqual({ ok: true });
    expect(avni.held[0]).toMatchObject({ ID: "i", "External ID": "discarded-i", "Encounter date time": on });
    expect(avni.held[0].observations).toEqual({ "Encounter ID": "P7BIR001", "PS Imaging form status": "Draft" });
    expect(found(avni)).toBeNull();
  });

  it("is refused when somebody else has saved it since the page was opened", async () => {
    const theirs = draft({ audit: { "Last modified at": "2026-12-22T09:00:00.000Z", "Last modified by": "dr.two" } });
    const avni = fakeAvni([theirs]);
    expect(await discard(avni)).toEqual({
      ok: false,
      stale: true,
      message: "This form was saved by dr.two after you opened this page, so the draft was not discarded. The page now shows what is saved.",
    });
    expect(avni.patch).not.toHaveBeenCalled();
  });

  it("is refused once the form is submitted, by an earlier try of one's own too", async () => {
    const submitted = draft({ observations: { "PS Imaging form status": "Submitted" }, audit: { "Last modified at": "2026-12-22T09:00:00.000Z", "Last modified by": "dr.one" } });
    const avni = fakeAvni([submitted]);
    const unsure = { answers: {}, observations: submitted.observations! };
    expect(await discard(avni, draft(), { unsure })).toMatchObject({ ok: false, stale: true, message: expect.stringContaining("was submitted under your own login") });
    expect(avni.patch).not.toHaveBeenCalled();
  });

  it("goes ahead when the version there is a save of one's own that got no answer", async () => {
    const sent = { ...draft().observations, "PS Imaging performed": "Ultrasound" };
    const avni = fakeAvni([draft({ observations: sent, audit: { "Last modified at": "2026-12-22T09:00:00.000Z" } })]);
    expect(await discard(avni, null, { unsure: { answers: {}, observations: sent } })).toEqual({ ok: true });
    expect(found(avni)).toBeNull();
  });

  it("has nothing to do when the draft is gone already", async () => {
    const avni = fakeAvni();
    expect(await discard(avni)).toEqual({ ok: true });
    expect(avni.patch).not.toHaveBeenCalled();
  });

  it("is done when only the answer to it was lost, and otherwise says that it is not", async () => {
    const avni = fakeAvni([draft()]);
    const real = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementationOnce(async (...args) => {
      await real(...args);
      throw lostReply();
    });
    expect(await discard(avni)).toEqual({ ok: true });
    const offline = fakeAvni([draft()]);
    offline.patch.mockRejectedValue(lostReply());
    const notDone = { ok: false, message: "The draft could not be discarded. Check your connection, then try again." };
    expect(await discard(offline)).toEqual(notDone);
    offline.visitsNow.mockRejectedValue(lostReply());
    expect(await discard(offline)).toEqual(notDone);
  });

  // 23 Dec 2026: it said "could not be discarded" of a draft that was gone, and the form went on as saved.
  it("is not said to have failed when it had left and Avni cannot be asked what became of it", async () => {
    const after = async (err: Error) => {
      const avni = fakeAvni([draft()]);
      avni.patch.mockImplementationOnce(() => {
        avni.visitsNow.mockRejectedValue(lostReply());
        return Promise.reject(err);
      });
      return ((await discard(avni)) as { message: string }).message;
    };
    const unconfirmed = "We could not confirm that the draft was discarded, because the connection dropped. Once you are connected, press Discard draft again.";
    expect(await after(lostReply())).toBe(unconfirmed);
    expect(await after(answered(504))).toBe(unconfirmed);
    expect(await after(answered(403))).toBe("Your account is not allowed to change this form, so the draft was not discarded.");
  });

  it("goes for the draft the page has open when the case has another one", async () => {
    const other = draft({ ID: "of-a-deleted-screening", "External ID": "breast-imaging-gone", observations: { "PS Imaging form status": "Draft", "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 5" } });
    const avni = fakeAvni([other, draft()]);
    const real = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementationOnce(async (...args) => {
      await real(...args);
      throw lostReply();
    });
    expect(await discard(avni)).toEqual({ ok: true });
    expect(avni.held[1]["External ID"]).toBe("discarded-i");
    expect(found(avni)).toBe(other);
  });

  // 23 Dec 2026: the one who had submitted it was told "saved", and the one who discarded it heard nothing of a submit.
  it("says when somebody submitted the form in the same moment", async () => {
    const avni = fakeAvni([draft()]);
    const real = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementationOnce((...args) => {
      avni.held[0] = draft({ observations: { ...draft().observations, "PS Imaging form status": "Submitted", "PS Mammogram BI-RADS": "BI-RADS 4" } });
      return real(...args);
    });
    expect(await discard(avni)).toEqual({ ok: true, warning: "Somebody submitted it in the same moment. If their answers are to stand, they have to submit the form again." });
    expect(found(avni)).toBeNull();
    expect(avni.held[0].observations).toEqual({ "Encounter ID": "P7BIR001", "PS Imaging form status": "Draft" });
  });

  // The one who gave it is told by the page the save went from (submit.ts). Left on the visit, it would bring the draft back.
  it("takes off, too, an answer that somebody's automatic save put on it in the same moment", async () => {
    const avni = fakeAvni([draft()]);
    const real = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementationOnce((...args) => {
      avni.held[0] = draft({ observations: { ...draft().observations, "PS Mammogram BI-RADS": "BI-RADS 4" } });
      return real(...args);
    });
    expect(await discard(avni)).toEqual({ ok: true });
    expect(found(avni)).toBeNull();
    expect(avni.held[0].observations).toEqual({ "Encounter ID": "P7BIR001", "PS Imaging form status": "Draft" });
  });

  // 23 Dec 2026: Avni's answer can come late. By then somebody had filled the form in again and submitted it, and all of it was taken off.
  it("leaves the form alone when somebody has filled it in since, or when it cannot be looked at again", async () => {
    const since = { "Encounter ID": "P7BIR001", "PS Imaging form status": "Submitted", "PS Mammogram BI-RADS": "BI-RADS 5" };
    for (const [then, left] of [["filled in", since], ["offline", { "Encounter ID": "P7BIR001", "PS Imaging form status": "Draft", "PS Mammogram BI-RADS": "BI-RADS 4" }]] as const) {
      const avni = fakeAvni([draft()]);
      const real = avni.patch.getMockImplementation()!;
      avni.patch.mockImplementationOnce(async (...args) => {
        avni.held[0] = draft({ observations: { ...draft().observations, "PS Mammogram BI-RADS": "BI-RADS 4" } });
        const answer = await real(...args);
        if (then === "offline") avni.visitsNow.mockRejectedValue(lostReply());
        else avni.held[0] = { ...answer, observations: since };
        return answer;
      });
      expect(await discard(avni)).toEqual({ ok: true });
      expect(avni.held[0].observations).toEqual(left);
    }
  });

  it("can be done again once somebody has filled in the draft that was discarded", async () => {
    const filled = draft({ "External ID": "discarded-i" });
    const avni = fakeAvni([filled]);
    expect(found(avni)).toBe(filled);
    expect(await discard(avni, filled)).toEqual({ ok: true });
    expect(found(avni)).toBeNull();
  });

  it("says why Avni refused", async () => {
    const avni = fakeAvni([draft()]);
    const saying = async (err: unknown) => {
      avni.patch.mockRejectedValueOnce(err);
      return ((await discard(avni)) as { message: string }).message;
    };
    expect(await saying(answered(403))).toBe("Your account is not allowed to change this form, so the draft was not discarded.");
    expect(await saying(turnedAway())).toBe("The draft could not be discarded: Avni is refusing requests from this site for a moment. Wait a minute, then try again.");
    expect(await saying(answered(500))).toBe("The draft could not be discarded (error 500). Try again; if it fails again, report it.");
    expect(await saying(new SignInEnded())).toBe(SIGN_IN_ENDED);
  });
});

// 23 Dec 2026: the page said the changes were discarded while Avni held them, or got them a moment later.
describe("discarding changes to a submitted form after an update that got no answer", () => {
  const submitted = (more: Record<string, unknown> = {}, audit = {}) =>
    draft({ observations: { "PS Imaging form status": "Submitted", "PS Breast density": "B", ...more }, audit: { "Last modified at": "2026-12-22T08:00:00.000Z", "Last modified by": "dr.one", ...audit } });
  const update = { answers: {}, observations: submitted({ "PS Breast density": "C" }).observations! };
  const later = { "Last modified at": "2026-12-22T09:00:00.000Z" };
  const undo = (avni: ReturnType<typeof fakeAvni>) => discardChanges({ formKey: "imaging", screening, screenings: [screening], saved: submitted(), me: "dr.one", unsure: update }, avni);

  it("goes ahead when the update is not in Avni", async () => {
    expect(await undo(fakeAvni([submitted()]))).toEqual({ ok: true });
  });

  it("says when it had gone in after all", async () => {
    expect(await undo(fakeAvni([submitted({ "PS Breast density": "C" }, later)]))).toEqual({
      ok: false,
      stale: true,
      message: "Your update had been saved after all, so what was in it is in Avni. The page now shows what is saved: to take an answer back, correct it and press Update.",
    });
  });

  it("says when somebody has saved the form since, or deleted it", async () => {
    expect(await undo(fakeAvni([submitted({ "PS Breast density": "D" }, { ...later, "Last modified by": "dr.two" })]))).toEqual({
      ok: false,
      stale: true,
      message: "This form was saved by dr.two after you opened this page, and your update may be in it. The page now shows what is saved.",
    });
    expect(await undo(fakeAvni([submitted({ "PS Breast density": "D" }, later)]))).toMatchObject({ message: expect.stringContaining("was saved under your own login after") });
    expect(await undo(fakeAvni())).toMatchObject({ ok: false, stale: true, message: "This form was deleted after you opened this page. The page now shows what is saved." });
  });

  it("keeps them while Avni cannot be asked", async () => {
    const offline = fakeAvni([submitted()]);
    offline.visitsNow.mockRejectedValueOnce(lostReply());
    expect(await undo(offline)).toEqual({
      ok: false,
      message: "Your changes were not discarded: your update may have been saved, and Avni could not be asked. Check your connection, then try again.",
    });
    offline.visitsNow.mockRejectedValueOnce(new SignInEnded());
    expect(await undo(offline)).toEqual({ ok: false, message: SIGN_IN_ENDED });
  });
});

describe("the question before it", () => {
  const audit = (created: string, changed: string) => ({
    "Created by": created,
    "Created at": "2026-12-20T04:30:00.000Z",
    "Last modified by": changed,
    "Last modified at": "2026-12-22T05:10:00.000Z",
  });
  const ask = (status: "draft" | "submitted", saved: EncounterApiResponse | null, behind: EncounterApiResponse | null = null) =>
    discardQuestion("imaging", { status, saved, behind, caseId: "P7BCS001", me: "dr.one" });

  it("says of changes to a submitted form what the form goes back to", () => {
    expect(ask("submitted", draft({ audit: audit("dr.one", "dr.two") }))).toEqual({
      title: "Discard your changes to Imaging & reports?",
      text: ["The form goes back to what is saved in Avni, last saved by dr.two on 22 Dec 2026, 10:40. What you have changed on this computer since then is deleted."],
      button: "Discard changes",
    });
  });

  it("says of a draft in Avni what goes, and whose work it is", () => {
    expect(ask("draft", draft({ audit: audit("dr.one", "dr.one") }))).toEqual({
      title: "Discard this draft of Imaging & reports?",
      text: ["All its answers and files are taken off Case P7BCS001, in Avni too, and the form is not started then. This cannot be undone."],
      button: "Discard draft",
    });
    expect(ask("draft", draft({ audit: audit("dr.two", "dr.one") })).text[1]).toBe("It was started by dr.two on 20 Dec 2026, 10:00, so their answers go too.");
    expect(ask("draft", draft({ audit: audit("dr.one", "dr.three") })).text[1]).toBe("It was last saved by dr.three on 22 Dec 2026, 10:40, so their answers go too.");
    expect(ask("draft", draft({ audit: audit("dr.two", "dr.three") })).text[1]).toBe(
      "It was started by dr.two on 20 Dec 2026, 10:00, and last saved by dr.three on 22 Dec 2026, 10:40, so their answers go too.",
    );
  });

  it("says which form the case shows then, when it has another one", () => {
    const mine = draft({ audit: audit("dr.one", "dr.one") });
    const submitted = draft({ observations: { "PS Imaging form status": "Submitted" }, audit: audit("dr.two", "dr.two") });
    expect(ask("draft", mine, submitted).text).toEqual([
      "All its answers and files are taken off Case P7BCS001, in Avni too. This cannot be undone. The case then goes back to the form submitted before, last saved by dr.two on 22 Dec 2026, 10:40.",
    ]);
    expect(ask("draft", mine, draft({ audit: audit("dr.two", "dr.two") })).text).toEqual([
      "All its answers and files are taken off Case P7BCS001, in Avni too. This cannot be undone. The case then shows another draft, last saved by dr.two on 22 Dec 2026, 10:40.",
    ]);
  });

  it("says of one that is only in this browser that nothing else changes", () => {
    expect(ask("draft", null).text).toEqual(["Your answers are only in this browser, and are deleted from it. Nothing changes in Avni."]);
  });

  it("does without a Case ID or a date where none is recorded", () => {
    expect(discardQuestion("imaging", { status: "draft", saved: draft({ audit: {} }), behind: null, caseId: null, me: "dr.one" }).text[0]).toContain("taken off this case");
    expect(ask("draft", draft(), draft({ audit: {} })).text[0]).toMatch(/The case then shows another draft\.$/);
    expect(ask("submitted", draft({ audit: {} })).text[0]).toMatch(/^The form goes back to what is saved in Avni\. /);
    expect(ask("submitted", draft({ audit: { "Last modified by": "dr.two" } })).text[0]).toMatch(/saved in Avni, last saved by dr\.two\. /);
  });
});
