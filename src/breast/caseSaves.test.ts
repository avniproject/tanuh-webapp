import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import type { Answers, Row } from "@/forms/engine/answers";
import type { FormView } from "@/forms/engine/formState";
import { answered, fakeAvni, HOSPITAL, lostReply, SECOND_HOSPITAL } from "./__fixtures__/fakeAvni";
import { memoryStorage } from "./__fixtures__/memoryStorage";
import { coded, given, made, womanWith } from "./__fixtures__/womanCase";
import { asideNote, putBackNote } from "./aside";
import { asideMarks, loadAside, type Aside } from "./asideStore";
import { AUTOSAVE_DELAY_MS, AUTOSAVE_RETRY_MS } from "./autosave";
import { BREAST_OBS, BREAST_VISITS, CLINICIAN_FORM_KEYS, isDiscarded, type ClinicianFormKey } from "./breastConcepts";
import { createCaseSaves } from "./caseSaves";
import { deleteDraft, loadDraft, type DraftScope } from "./drafts";
import { versionOf } from "./version";
import { openedView, viewOf, withHospital, withSaved, type WomanCase } from "./womanCase";

const scope: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const height = (cm: number) => given("assessment", "PS Height cm", cm);
const weight = (kg: number) => given("assessment", "PS Weight kg", kg);
const waist = (cm: number) => given("assessment", "PS Waist circumference cm", cm);
const notes = (text: string) => given("clinician", "PS Clinician case notes", text);
type Avni = ReturnType<typeof fakeAvni>;

/** The case as the page reads it from Avni. She was referred to the first hospital of the user's `area`. */
function asRead(avni: Avni, area = [HOSPITAL]): WomanCase {
  const saved: Partial<Record<ClinicianFormKey, EncounterApiResponse>> = {};
  for (const form of CLINICIAN_FORM_KEYS) {
    const visit = avni.held.find((v) => v["Encounter type"] === BREAST_VISITS[form].name && !isDiscarded(v["External ID"]));
    if (visit) saved[form] = visit;
  }
  const screening = { "Encounter ID": "P7BCS001", "PS Family cancer history": "Yes", [BREAST_OBS.facility]: { Facility: area[0].name } };
  return { ...womanWith(screening, saved), placesOf: () => area };
}

/** The case page of dr.one, opened on what Avni holds (or held, when it was read earlier), in a browser that keeps `storage`. */
function open(avni: Avni, storage = memoryStorage(), read = asRead(avni), area = [HOSPITAL]) {
  const line = { down: false };
  let losing = false;
  const through =
    <A extends unknown[]>(call: (...args: A) => Promise<EncounterApiResponse>) =>
    async (...args: A) => {
      const visit = await call(...args);
      if (!losing) return visit;
      losing = false;
      line.down = true;
      throw lostReply();
    };
  const shown = { woman: null as WomanCase | null, states: [] as string[], arrived: [] as string[], asides: {} as Partial<Record<ClinicianFormKey, Aside>> };
  const invalidate = vi.fn();
  const schedule = vi.fn().mockResolvedValue(undefined);
  const settled = vi.fn().mockResolvedValue(undefined);
  const saves = createCaseSaves({
    storage,
    scope,
    me: "dr.one",
    api: {
      create: through(avni.create),
      patch: through(avni.patch),
      schedule,
      settled,
      visitsOf: (_, of) => (line.down ? Promise.reject(lostReply()) : avni.visitsNow(of as ClinicianFormKey)),
      invalidate,
    },
    show: {
      woman: (w) => (shown.woman = w),
      state: (form, state, reason) => shown.states.push(`${form}:${state}${reason ? ` (${reason})` : ""}`),
      arrived: (form) => shown.arrived.push(form),
      asides: (asides) => (shown.asides = asides),
    },
  });
  saves.opened(read);
  const views: Partial<Record<ClinicianFormKey, FormView>> = {};
  const copy = (form: ClinicianFormKey) => loadDraft(storage, scope, "s", form);
  /** The form starts from the saved answers, or from a copy, and is changed like this. */
  const type = (form: ClinicianFormKey, more: Answers) => {
    const woman = saves.woman()!;
    const kept = copy(form);
    const before = views[form]?.kept ?? (kept ? withHospital(woman, form, kept.answers) : openedView(woman, form).kept);
    return saves.changed(form, (views[form] = viewOf(woman, form, { ...before, ...more })));
  };
  /** The user goes to another step: the form is drawn again when they come back to it. */
  const leave = (form: ClinicianFormKey) => void delete views[form];
  /** Avni takes the next save in, and neither its answer nor anything after it comes through until `line.down` is false. */
  const loseNext = () => void (losing = true);
  /** The page reads the case afresh, to put the answers set aside of a form back into it say, and its forms are drawn again. */
  const reread = (putBack?: ClinicianFormKey) => {
    saves.closed(putBack);
    CLINICIAN_FORM_KEYS.forEach((form) => delete views[form]);
    return saves.opened(asRead(avni, area));
  };
  return { saves, shown, storage, line, copy, type, leave, loseNext, reread, invalidate, schedule, settled, view: (form: ClinicianFormKey) => views[form]! };
}
/** The next new visit is on its way until told to land. */
function landing(avni: Avni) {
  const real = avni.create.getMockImplementation()!;
  let land = () => {};
  avni.create.mockImplementationOnce(async (body) => {
    await new Promise<void>((done) => (land = done));
    return real(body);
  });
  return () => land();
}
const draftOf = (observations: Record<string, unknown>) => made("assessment", "a", "2026-12-02T05:00:00.000Z", { "PS Assessment form status": "Draft", ...observations });
/** An imaging draft with one answer on it, and that answer taken off. */
const advised = () => made("imaging", "i", "2026-12-02T05:00:00.000Z", { "PS Imaging form status": "Draft", "PS Biopsy status": "Advised – not yet done" });
const noBiopsy = given("imaging", "PS Biopsy status", undefined);
const last = (list: string[]) => list[list.length - 1];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a form in progress", () => {
  it("is kept in this browser at once and saved to Avni soon after: the copy goes, and the next save builds on that visit", async () => {
    const avni = fakeAvni();
    const { saves, shown, copy, type, invalidate } = open(avni);
    expect(type("assessment", height(158))).toEqual({ unsaved: true, kept: true });
    expect(copy("assessment")).toMatchObject({ answers: height(158), basedOn: null, caseId: "P7BCS001", update: false, changed: Object.keys(height(158)) });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.held.map((v) => v.observations?.["PS Height cm"])).toEqual([158]);
    expect(copy("assessment")).toBeNull();
    expect(saves.woman()!.submitted.assessment).toBe(avni.held[0]);
    expect(shown.woman).toBe(saves.woman());
    expect(invalidate).toHaveBeenCalled();
    type("assessment", weight(60));
    await saves.flush();
    expect([avni.create.mock.calls.length, avni.patch.mock.calls.length]).toEqual([1, 1]);
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Height cm": 158, "PS Weight kg": 60 })]);
    expect(last(shown.states)).toBe("assessment:saved");
  });

  it("keeps what is typed while a save is on its way, as a change to the version that save makes", async () => {
    const avni = fakeAvni();
    const { saves, copy, type } = open(avni);
    type("assessment", height(158));
    const sending = saves.flush();
    type("assessment", weight(60));
    await sending;
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
  });

  // A wrong tap that was the form's only answer: taken off without a connection, it was still there at the next visit.
  it("is kept as well when its only answer was taken off, and goes once there is a connection", async () => {
    const avni = fakeAvni([advised()]);
    const offline = open(avni);
    offline.line.down = true;
    expect(offline.type("imaging", noBiopsy)).toEqual({ unsaved: true, kept: true });
    await offline.saves.stop();
    const { saves, copy, type } = open(avni, offline.storage);
    expect(copy("imaging")).toMatchObject({ answers: {}, changed: Object.keys(noBiopsy) });
    type("imaging", {}); // the form starts from the copy, and says so
    await saves.flush();
    expect(avni.held.map((v) => v.observations?.["PS Biopsy status"] ?? null)).toEqual([null]);
    expect(copy("imaging")).toBeNull();
  });

  it("leaves no copy when a change is undone", () => {
    const { copy, type } = open(fakeAvni([draftOf({ "PS Height cm": 158 })]));
    type("assessment", height(160));
    expect(copy("assessment")).not.toBeNull();
    expect(type("assessment", height(158))).toEqual({ unsaved: false, kept: false });
    expect(copy("assessment")).toBeNull();
  });

  // One that was left behind made signing out warn of a form that was in Avni.
  it("leaves none either when the form is submitted after that", async () => {
    const { saves, copy, type, view } = open(fakeAvni([draftOf({ "PS Height cm": 158 })]));
    type("assessment", height(160));
    type("assessment", height(158));
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: true });
    expect(copy("assessment")).toBeNull();
  });

  // It is an id here and a name in Avni. The update said nothing, and a colleague with the form open was refused over it.
  it("sends nothing when another hospital is picked and then the saved one again", async () => {
    const avni = fakeAvni([draftOf({ "PS Institution": { "Mammography Centre": HOSPITAL.name } })]);
    const area = [HOSPITAL, SECOND_HOSPITAL];
    const { copy, shown, type } = open(avni, memoryStorage(), asRead(avni, area), area);
    const picked = (hospital: typeof HOSPITAL) => type("assessment", given("assessment", "PS Institution", hospital.uuid));
    picked(SECOND_HOSPITAL);
    expect(picked(HOSPITAL)).toEqual({ unsaved: false, kept: false });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.patch).not.toHaveBeenCalled();
    expect([copy("assessment"), last(shown.states)]).toEqual([null, "assessment:null"]);
  });

  // Two windows of one user share a copy in this browser: the last change is in it.
  it("leaves the copy alone that another window of the same user has written since", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const a = open(avni);
    const b = open(avni, a.storage);
    a.type("assessment", weight(60));
    b.saves.changed("assessment", viewOf(b.saves.woman()!, "assessment", { ...height(158), ...waist(80) }));
    await a.saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Weight kg": 60 });
    expect(a.copy("assessment")).toMatchObject({ changed: Object.keys(waist(80)) });
  });

  // PE-414: a review saved half-way showed on phones as a visit that had taken place.
  it("stays in this browser until it is submitted, when it is the clinician review", async () => {
    const avni = fakeAvni();
    const { saves, copy, type, view } = open(avni);
    type("clinician", notes("Seen."));
    await saves.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(avni.held).toEqual([]);
    expect(copy("clinician")).toMatchObject({ answers: notes("Seen.") });
    expect(await saves.submit("clinician", view("clinician"))).toEqual({ ok: true, warning: null });
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Clinician case notes": "Seen.", "PS Clinician form status": "Submitted" })]);
    expect(copy("clinician")).toBeNull();
  });

  it("is sent only by Update once it was submitted", async () => {
    const avni = fakeAvni([draftOf({ "PS Assessment form status": "Submitted" })]);
    const { saves, shown, copy, type } = open(avni);
    type("assessment", height(158));
    await saves.flush();
    expect(avni.patch).not.toHaveBeenCalled();
    expect([shown.states, shown.arrived]).toEqual([[], []]);
    expect(copy("assessment")).toMatchObject({ answers: height(158), update: true });
  });

  // Otherwise it would count as unsaved for good, and hold back marking the case complete.
  it("counts as saved also when Avni words an answer another way", async () => {
    const avni = fakeAvni();
    const { saves, copy, type } = open(avni);
    const real = avni.create.getMockImplementation()!;
    avni.create.mockImplementationOnce((body) => real({ ...body, observations: { ...body.observations, "PS Height cm": 158.4 } }));
    type("assessment", height(158.44));
    await saves.flush();
    expect(type("assessment", {})).toEqual({ unsaved: false, kept: false }); // drawn again, nothing typed
    expect(copy("assessment")).toBeNull();
  });

  it("waits in this browser, once the case was read afresh, until the form is drawn again", async () => {
    const avni = fakeAvni();
    const { saves, copy, type } = open(avni);
    type("assessment", height(158));
    saves.closed();
    saves.opened(womanWith({}));
    await saves.flush();
    expect(avni.create).not.toHaveBeenCalled();
    expect(copy("assessment")).toMatchObject({ answers: height(158) });
  });

  // It used to go all the same, and the page then took its own save for one made in another window.
  it("is not sent any more when the case is read afresh before the save has left", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, copy, type, reread } = open(avni);
    type("assessment", weight(60));
    const saving = saves.flush(); // still reading the form
    reread();
    await saving;
    expect(avni.patch).not.toHaveBeenCalled();
    expect(copy("assessment")).toMatchObject({ answers: weight(60) });
    type("assessment", {}); // the form starts from the copy, and says so
    await saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 158, "PS Weight kg": 60 });
    expect(last(shown.states)).toBe("assessment:saved");
  });

  // The page draws the old form once more after it has let go of the case: the case read next is not changed by that.
  it("says nothing of a form while no case is open", async () => {
    const { saves, copy, type, view } = open(fakeAvni());
    type("assessment", height(158));
    await saves.discard("assessment");
    saves.closed();
    expect(saves.changed("assessment", view("assessment"))).toBeNull();
    expect(copy("assessment")).toBeNull();
  });
});

// 22 Dec 2026: after a lost reply the page took its own save for somebody else's, and what was typed next was dropped.
describe("a save whose answer was lost", () => {
  it("is found at the next one, which goes on from it", async () => {
    const avni = fakeAvni();
    const { saves, shown, line, copy, type, loseNext } = open(avni);
    type("assessment", height(158));
    loseNext();
    await saves.flush();
    expect(last(shown.states)).toBe("assessment:retry");
    type("assessment", weight(60));
    line.down = false;
    await saves.flush();
    expect(last(shown.states)).toBe("assessment:saved");
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Height cm": 158, "PS Weight kg": 60 })]);
    expect(copy("assessment")).toBeNull();
    expect(saves.woman()!.submitted.assessment).toBe(avni.held[0]);
  });

  it("is found as well when the page was loaded again in between, with what was typed after it", async () => {
    const avni = fakeAvni();
    const before = open(avni);
    before.type("assessment", height(158));
    before.loseNext();
    await before.saves.flush();
    before.type("assessment", weight(60));
    before.saves.forget();
    const { saves, copy, type } = open(avni, before.storage);
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
    type("assessment", {}); // the form starts from the copy, and says so
    await saves.flush();
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Height cm": 158, "PS Weight kg": 60 })]);
    expect(copy("assessment")).toBeNull();
  });

  // Read before the save landed, the page starts from the old version, and the save arrives under it.
  it("is known from the copy when it lands after the page was loaded again", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 150 })]);
    const readEarlier = asRead(avni);
    const before = open(avni);
    before.type("assessment", height(158));
    before.loseNext();
    await before.saves.flush();
    before.saves.forget();
    const { saves, shown, type } = open(avni, before.storage, readEarlier);
    type("assessment", weight(60));
    await saves.flush();
    expect(last(shown.states)).toBe("assessment:saved");
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Height cm": 158, "PS Weight kg": 60 })]);
  });

  // Another window of the same user writes over that copy, or deletes it. Only a note that was found there can have been its.
  describe("is still known to the page that sent it once the copy that says so is gone", () => {
    const goesAgain = async ({ saves, shown, storage, line }: ReturnType<typeof open>) => {
      expect(last(shown.states)).toBe("assessment:retry");
      deleteDraft(storage, scope, "s", "assessment");
      line.down = false;
      await saves.flush();
      return last(shown.states);
    };

    it("when it was the page's first", async () => {
      const page = open(fakeAvni());
      page.type("assessment", height(158));
      page.loseNext();
      await page.saves.flush();
      expect(await goesAgain(page)).toBe("assessment:saved");
    });

    it("when it was built on one that was found in the copy", async () => {
      const avni = fakeAvni([draftOf({ "PS Height cm": 150 })]);
      const readEarlier = asRead(avni);
      const before = open(avni);
      before.type("assessment", height(158));
      before.loseNext();
      await before.saves.flush();
      before.saves.forget();
      const page = open(avni, before.storage, readEarlier);
      page.type("assessment", weight(60));
      page.loseNext();
      await page.saves.flush();
      expect(await goesAgain(page)).toBe("assessment:saved");
    });
  });

  // 23 Dec 2026, in the random runs: a page opened while the save was out took it for its own, and blanked what it had saved.
  describe("only seemed lost to a second window of the same user, opened while it was on its way", () => {
    /** `begun`: the user comes to the form there while the save is still out, and has its answers from the copy. */
    async function secondWindow(begun = false) {
      const avni = fakeAvni();
      const [first, land] = [open(avni), landing(avni)];
      first.type("assessment", height(158));
      const saving = first.saves.flush();
      await vi.advanceTimersByTimeAsync(0);
      const second = open(avni, first.storage);
      expect(second.copy("assessment")?.sent).toBeTruthy();
      if (begun) second.type("assessment", weight(60));
      land();
      await saving;
      // Otherwise it comes to the form only now. The copy the first window had is gone, so the form is empty there.
      if (!begun) second.type("assessment", weight(60));
      return { avni, second };
    }
    const held = (avni: Avni) => avni.held.map((v) => [v["External ID"], v.observations?.["PS Height cm"], v.observations?.["PS Weight kg"]]);

    it("is not written over, by an automatic save or a submit", async () => {
      for (const begun of [false, true]) {
        const [drafts, submits] = [await secondWindow(begun), await secondWindow(begun)];
        await drafts.second.saves.flush();
        expect(last(drafts.second.shown.states)).toBe("assessment:conflict (This form was saved under your own login, in another window or on another computer,)");
        expect(await submits.second.saves.submit("assessment", submits.second.view("assessment"))).toMatchObject({ ok: false, stale: true });
        for (const { avni } of [drafts, submits]) expect(held(avni)).toEqual([["breast-assessment-s", 158, undefined]]);
      }
    });

    it("does not go when the second window discards what it has", async () => {
      for (const begun of [false, true]) {
        const { avni, second } = await secondWindow(begun);
        expect(await second.saves.discard("assessment")).toEqual({ ok: true });
        expect(held(avni)).toEqual([["breast-assessment-s", 158, undefined]]);
        expect(second.copy("assessment")).toBeNull();
      }
    });
  });

  // 24 Dec 2026, in the random runs: a window that was open before the update said "discarded", above the update's answers.
  it("was an update from another window of the same user: Avni is asked before the changes are discarded here", async () => {
    for (const wentIn of [true, false]) {
      const avni = fakeAvni([draftOf({ "PS Assessment form status": "Submitted", "PS Height cm": 150 })]);
      const first = open(avni);
      const second = open(avni, first.storage);
      first.type("assessment", height(158));
      if (wentIn) first.loseNext();
      else avni.patch.mockRejectedValueOnce(lostReply());
      expect(await first.saves.submit("assessment", first.view("assessment"))).toMatchObject({ ok: false, retry: true });
      expect(await second.saves.discard("assessment")).toEqual(wentIn ? { ok: false, stale: true, message: expect.stringContaining("Your update had been saved after all") } : { ok: true });
      expect(second.copy("assessment")).toBeNull();
    }
  });

  it("was the first draft, from another window of the same user: discarding it here takes it off Avni as well", async () => {
    const avni = fakeAvni();
    const first = open(avni);
    const second = open(avni, first.storage);
    first.type("assessment", height(158));
    first.loseNext();
    await first.saves.flush();
    expect(avni.held.map((v) => v["External ID"])).toEqual(["breast-assessment-s"]);
    expect(await second.saves.discard("assessment")).toEqual({ ok: true });
    expect(avni.held.map((v) => v["External ID"])).toEqual(["discarded-new-1"]);
    expect(second.copy("assessment")).toBeNull();
  });

  // A colleague had added to the draft after this window had read it, and the other window had built on that. This one would have taken off what it never showed.
  it("was sent from another window on a newer version than the one shown here: the draft is not discarded, as a colleague's answers can be on it", async () => {
    for (const [begun, way] of [[true, "lost"], [false, "lost"], [true, "on its way"]] as const) {
      const avni = fakeAvni(begun ? [draftOf({ "PS Height cm": 158 })] : []);
      const older = open(avni);
      const theirs = draftOf({ "PS Height cm": 158, "PS Waist circumference cm": 90 });
      avni.held[0] = { ...theirs, audit: { "Last modified at": "2026-12-22T09:00:00.000Z", "Last modified by": "dr.two" } } as EncounterApiResponse;
      const newer = open(avni, older.storage);
      newer.type("assessment", weight(60));
      let looked = () => {};
      if (way === "lost") newer.loseNext();
      else newer.settled.mockImplementationOnce(() => new Promise<void>((done) => (looked = done)));
      const sending = newer.saves.flush();
      if (way === "lost") await sending;
      else await vi.advanceTimersByTimeAsync(0);
      const inAvni = structuredClone(avni.held);
      expect(inAvni[0].observations).toMatchObject({ "PS Waist circumference cm": 90, "PS Weight kg": 60 });
      expect(await older.saves.discard("assessment")).toMatchObject({ ok: false, stale: true, message: expect.stringContaining("so the draft was not discarded") });
      expect(avni.held).toEqual(inAvni);
      looked();
      await sending;
    }
  });

  it("keeps the copy when the change is undone, and the old answer goes back to Avni", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, line, copy, type, loseNext } = open(avni);
    type("assessment", height(160));
    loseNext();
    await saves.flush();
    expect(avni.held[0].observations?.["PS Height cm"]).toBe(160);
    expect(type("assessment", height(158))).toEqual({ unsaved: true, kept: true });
    line.down = false;
    await saves.flush();
    expect(avni.held[0].observations?.["PS Height cm"]).toBe(158);
    expect(copy("assessment")).toBeNull();
  });

  it("was the submit: the automatic save after it writes nothing over it, tells the page, and leaves the rest for Update", async () => {
    const avni = fakeAvni();
    const { saves, shown, line, copy, type, loseNext, view } = open(avni);
    type("assessment", height(158));
    loseNext();
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, unsure: true });
    type("assessment", weight(60));
    line.down = false;
    await saves.flush();
    expect(shown.arrived).toEqual(["assessment"]);
    expect(avni.held.map((v) => v.observations?.["PS Weight kg"])).toEqual([undefined]);
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
  });

  // While a file uploads, the page does not read the case afresh, and the form goes on from what is on the screen.
  it("was the submit: what was typed since stays a change on a page that is not read afresh yet", async () => {
    const avni = fakeAvni();
    const { saves, line, copy, type, loseNext, view } = open(avni);
    type("assessment", height(158));
    loseNext();
    await saves.submit("assessment", view("assessment"));
    type("assessment", weight(60));
    line.down = false;
    await saves.flush();
    expect(type("assessment", {})).toEqual({ unsaved: true, kept: true });
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
  });

  it("was the submit, and the next one fails: what was typed since still waits for Update", async () => {
    const avni = fakeAvni();
    const { saves, shown, line, copy, type, loseNext, view } = open(avni);
    type("assessment", height(158));
    loseNext();
    await saves.submit("assessment", view("assessment"));
    type("assessment", weight(60));
    line.down = false;
    avni.patch.mockRejectedValueOnce(answered(500));
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.patch).toHaveBeenCalledTimes(1);
    expect(shown.arrived).toEqual(["assessment"]);
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
  });
});

describe("what a colleague saved, taken in while a form is being filled in", () => {
  const results = (modified: string) => made("imaging", "i", "2026-12-03T05:00:00.000Z", { "PS Imaging form status": "Draft", "PS Imaging performed": "Ultrasound" }, modified);
  const [V1, V2] = [results("2026-12-03T05:00:00.000Z"), results("2026-12-04T05:00:00.000Z")];
  const typed = coded("imaging", "PS Biopsy status", "Advised – not yet done");

  it("is what the page works from, with the form on the screen left as it is", () => {
    const { saves, shown, type } = open(fakeAvni([V1]));
    type("clinician", notes("Seen."));
    expect(saves.refresh((w) => withSaved(w, "imaging", V2))).toBe(true);
    expect(saves.woman()!.submitted.imaging).toBe(V2);
    expect(shown.woman).toBe(saves.woman());
  });

  // Taken in under them, the next save would build on her version unseen and write over it.
  it("is not taken in under changes to that form which are only here: the case has to be read afresh", () => {
    const { saves, type } = open(fakeAvni([V1]));
    type("imaging", typed);
    expect(saves.refresh((w) => withSaved(w, "imaging", V2))).toBe(false);
    expect(saves.woman()!.submitted.imaging).toBe(V1);
    expect(saves.refresh((w) => withSaved(w, "clinician", made("clinician", "c", "2026-12-04T05:00:00.000Z", {})))).toBe(true);
  });

  it("is taken in again once those changes are in Avni", async () => {
    const avni = fakeAvni([V1]);
    const { saves, type, view } = open(avni);
    type("imaging", typed);
    await saves.flush();
    expect(saves.refresh((w) => withSaved(w, "imaging", V2))).toBe(true);
    saves.refresh((w) => withSaved(w, "imaging", avni.held[0]));
    type("imaging", coded("imaging", "PS Biopsy status", "Not advised"));
    await saves.submit("imaging", view("imaging"));
    saves.closed();
    saves.opened(asRead(avni));
    expect(saves.refresh((w) => withSaved(w, "imaging", V2))).toBe(true);
  });

  // 23 Dec 2026: such an answer passed for sent. It went nowhere, was kept nowhere, and the form still said "Draft saved".
  it("is what the next change is judged against, also one that sets an answer back to what this page had saved", async () => {
    const avni = fakeAvni([V1]);
    const { saves, shown, copy, type } = open(avni);
    type("imaging", typed);
    await saves.flush();
    await avni.patch("i", { "Encounter type": BREAST_VISITS.imaging.name, observations: { "PS Biopsy status": "Not advised" } });
    expect(saves.refresh((w) => withSaved(w, "imaging", avni.held[0]))).toBe(true);
    expect(last(shown.states)).toBe("imaging:null");
    expect(type("imaging", typed)).toEqual({ unsaved: true, kept: true });
    expect(copy("imaging")).toMatchObject({ answers: typed, basedOn: versionOf(avni.held[0]) });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.held[0].observations).toMatchObject({ "PS Biopsy status": "Advised – not yet done" });
  });

  it("nor under a copy found when the case was opened, whose form was not shown yet", () => {
    const avni = fakeAvni([V1]);
    const before = open(avni);
    before.type("imaging", typed);
    before.saves.forget();
    expect(open(avni, before.storage).saves.refresh((w) => withSaved(w, "imaging", V2))).toBe(false);
  });
});

describe("a save that does not go in", () => {
  it("is given up when somebody else has saved the form, and says who", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, type } = open(avni);
    avni.held[0] = { ...draftOf({ "PS Height cm": 170 }), audit: { "Last modified at": "2026-12-22T09:00:00.000Z", "Last modified by": "dr.two" } } as (typeof avni.held)[0];
    type("assessment", weight(60));
    await saves.flush();
    expect(last(shown.states)).toBe("assessment:conflict (This form was saved by dr.two)");
    expect(avni.held[0].observations?.["PS Weight kg"]).toBeUndefined();
  });

  // Two people on one form, saving in the same second: the later save used to take the form as its own.
  it("is given up when a colleague's save crossed it, so that the next one wipes nothing of theirs", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, type, reread } = open(avni);
    const patch = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementationOnce((uuid, body) => {
      avni.held[0] = draftOf({ "PS Height cm": 158, "PS Hip circumference cm": 90 });
      return patch(uuid, body);
    });
    type("assessment", weight(60));
    await saves.flush();
    expect(last(shown.states)).toBe("assessment:conflict (This form was saved by someone else)");
    type("assessment", height(160));
    await saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 158, "PS Hip circumference cm": 90, "PS Weight kg": 60 });
    reread();
    expect(shown.asides.assessment?.answers).toEqual(height(160)); // the weight went in
    expect(asideNote("assessment", shown.asides.assessment!, "dr.one")).toContain("because someone else saved the form before they were sent.");
  });

  it("is given up when Avni refuses it, and says why", async () => {
    const avni = fakeAvni();
    avni.create.mockRejectedValueOnce(answered(403));
    const { saves, shown, copy, type } = open(avni);
    type("assessment", height(158));
    await saves.flush();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS * 2);
    expect(avni.create).toHaveBeenCalledTimes(1);
    expect(last(shown.states)).toMatch(/^assessment:refused \(Your account is not allowed to save this form/);
    expect(copy("assessment")).toMatchObject({ answers: height(158) });
    expect(copy("assessment")).not.toHaveProperty("sent");
  });
});

// SF004: a colleague's save used to drop them without a word.
describe("answers that somebody else's save kept out of Avni", () => {
  const byOther = (observations: Record<string, unknown>, on = "2026-12-22T09:00:00.000Z") =>
    ({ ...draftOf(observations), audit: { "Last modified at": on, "Last modified by": "dr.two" } }) as EncounterApiResponse;
  /** Weight typed here while a colleague saved the form, and the case read afresh. */
  const clash = async (theirs: Record<string, unknown> = { "PS Height cm": 170, "PS Weight kg": 80 }, typed: Answers = weight(60)) => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const page = open(avni);
    avni.held[0] = byOther(theirs);
    page.type("assessment", typed);
    await page.saves.flush();
    page.reread();
    return { avni, ...page };
  };
  const waiting = (storage: Storage) => loadAside(storage, scope, "s", "assessment");

  it("are shown once the case is read afresh, with only what was changed here, and are no copy of the form any more", async () => {
    const { shown, copy, storage } = await clash();
    expect(shown.asides.assessment).toMatchObject({ answers: weight(60) });
    expect(waiting(storage)).toEqual(shown.asides.assessment);
    expect(copy("assessment")).toBeNull();
  });

  it("are not kept apart when that save says the same", async () => {
    const { shown, storage } = await clash({ "PS Height cm": 170, "PS Weight kg": 60 });
    expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
  });

  it("are not kept apart once Avni has them some other way: typed again, say", async () => {
    const { saves, shown, storage, type } = await clash();
    type("assessment", weight(60));
    expect(Object.keys(shown.asides)).toEqual(["assessment"]);
    await saves.flush();
    expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
  });

  it("are put back as changes to the form as it is now, and go to Avni once it is drawn again", async () => {
    const { avni, saves, shown, storage, copy, reread, type } = await clash();
    expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0 });
    expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    expect(copy("assessment")).toMatchObject({ answers: { ...height(170), ...weight(60) }, basedOn: versionOf(avni.held[0]), changed: Object.keys(weight(60)) });
    type("assessment", {}); // the form starts from the copy, and says so
    await saves.flush();
    expect(avni.held.map((v) => v.observations)).toEqual([expect.objectContaining({ "PS Height cm": 170, "PS Weight kg": 60 })]);
  });

  it("are put back also when they take the form's last answer off", async () => {
    const avni = fakeAvni([advised()]);
    const { saves, shown, type, reread } = open(avni);
    avni.held[0] = { ...advised(), audit: byOther({}).audit };
    type("imaging", noBiopsy);
    await saves.flush();
    reread();
    expect(shown.asides.imaging?.answers).toEqual({ [Object.keys(noBiopsy)[0]]: null });
    expect(reread("imaging")).toMatchObject({ back: 1, left: 0 });
    type("imaging", {});
    await saves.flush();
    expect(avni.held.map((v) => v.observations?.["PS Biopsy status"] ?? null)).toEqual([null]);
  });

  it("are put back beside what was typed since", async () => {
    const { copy, type, reread } = await clash();
    type("assessment", height(171));
    reread("assessment");
    expect(copy("assessment")).toMatchObject({ answers: { ...height(171), ...weight(60) } });
  });

  // 23 Dec 2026: they went back on the version the page showed. A colleague still typing had saved again by then, so they
  // were kept out a second time while the page said they were back.
  it("are put back on the form as a colleague has saved it by then", async () => {
    const { avni, saves, shown, copy, type, reread } = await clash();
    avni.held[0] = byOther({ "PS Height cm": 172, "PS Weight kg": 80 }, "2026-12-22T11:00:00.000Z");
    expect(reread("assessment")).toMatchObject({ back: 1, left: 0 });
    expect(shown.asides).toEqual({});
    expect(copy("assessment")).toMatchObject({ answers: { ...height(172), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
    type("assessment", {});
    await saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 172, "PS Weight kg": 60 });
  });

  // Found in a test on 23 Dec 2026: a colleague had answered the question once more while the list stood there. That
  // answer, the graver one, was replaced by one given before it, and nobody was told that it had been there.
  it("wait for the user to see it when a colleague has answered the same question again since they were listed", async () => {
    const { avni, saves, shown, storage, copy, type, reread } = await clash({ "PS Height cm": 170, "PS Weight kg": 80 }, { ...weight(60), ...waist(85) });
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 82 }, "2026-12-22T11:00:00.000Z");
    expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0, since: 1 });
    expect(shown.asides.assessment?.answers).toEqual(weight(60));
    expect(waiting(storage)).toEqual(shown.asides.assessment);
    expect(copy("assessment")?.answers).toMatchObject({ ...height(170), ...weight(82), ...waist(85) });
    expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0 }); // seen by now
    expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    type("assessment", {});
    await saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Weight kg": 60, "PS Waist circumference cm": 85 });
  });

  it("wait as well when they were typed under the list, over what a colleague has answered by then", async () => {
    const { avni, shown, copy, type, reread } = await clash();
    type("assessment", waist(85));
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 80, "PS Waist circumference cm": 95 }, "2026-12-22T11:00:00.000Z");
    expect(reread("assessment")).toMatchObject({ back: 1, left: 0, since: 1 });
    expect(shown.asides.assessment?.answers).toEqual(waist(85));
    expect(copy("assessment")?.answers).toMatchObject({ ...weight(60), ...waist(95) });
  });

  it("go back at once where a colleague has only taken the answer off since, as nothing is replaced then", async () => {
    const { avni, shown, reread } = await clash();
    avni.held[0] = byOther({ "PS Height cm": 170 }, "2026-12-22T11:00:00.000Z");
    expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0 });
    expect(shown.asides).toEqual({});
  });

  it("are put back together with those a second save by a colleague has kept out since they were listed", async () => {
    const { avni, saves, shown, copy, type, reread } = await clash();
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 80, "PS Waist circumference cm": 95 }, "2026-12-22T11:00:00.000Z");
    type("assessment", height(150));
    await saves.flush();
    expect(last(shown.states)).toMatch(/^assessment:conflict/);
    expect(reread("assessment")).toMatchObject({ back: 2, left: 0 });
    expect(copy("assessment")).toMatchObject({ answers: { ...height(150), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
    expect(shown.asides).toEqual({});
  });

  it("need no putting back once somebody has saved the same", async () => {
    const { avni, shown, copy, reread } = await clash();
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 60 }, "2026-12-22T11:00:00.000Z");
    expect(reread("assessment")).toMatchObject({ back: 0, left: 0 });
    expect([shown.asides, copy("assessment")]).toEqual([{}, null]);
  });

  // 23 Dec 2026: these were deleted while the page said they were back in the form.
  describe("and that the form does not ask for as the colleague left it", () => {
    const yes = (name: string) => coded("assessment", name, "Yes");
    const size = coded("assessment", "PS Lump size", "More than 2 cm");
    const lump = async (more: Answers = {}) => {
      const avni = fakeAvni([draftOf({ "PS Clinical breast examination done": "Yes", "PS Examination lump detected": "Yes" })]);
      const page = open(avni);
      avni.held[0] = byOther({ "PS Clinical breast examination done": "Yes", "PS Examination lump detected": "No" });
      page.type("assessment", { ...size, ...more });
      await page.saves.flush();
      page.reread();
      return { avni, ...page };
    };

    it("stay set aside, and nothing is written into the form", async () => {
      const { shown, storage, copy, reread } = await lump();
      expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 0, left: 1, newer: 0 });
      expect(shown.asides.assessment).toMatchObject({ answers: size, by: "dr.two" });
      expect(waiting(storage)).toEqual(shown.asides.assessment);
      expect(copy("assessment")).toBeNull();
    });

    it("stay set aside when the others go back", async () => {
      const { shown, storage, copy, reread } = await lump(weight(60));
      expect(reread("assessment")).toMatchObject({ back: 1, left: 1 });
      expect(shown.asides.assessment?.answers).toEqual(size);
      expect(waiting(storage)?.answers).toEqual(size);
      expect(copy("assessment")?.answers).toMatchObject(weight(60));
      expect(copy("assessment")?.answers).not.toHaveProperty(Object.keys(size));
    });

    it("go back once the answer that hides them is put right", async () => {
      const { avni, saves, shown, storage, type, reread } = await lump();
      type("assessment", yes("PS Examination lump detected"));
      expect(reread("assessment")).toMatchObject({ back: 1, left: 0 });
      expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
      type("assessment", {});
      await saves.flush();
      expect(avni.held[0].observations).toMatchObject({ "PS Examination lump detected": "Yes", "PS Lump size": "More than 2 cm" });
    });
  });

  it("stay where they are when this browser cannot take them into the form, also when they are only on the page", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, storage, copy, type, reread } = open(avni);
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 80 });
    type("assessment", weight(60));
    const { setItem } = storage;
    storage.setItem = () => {
      throw new Error("full");
    };
    await saves.flush();
    reread();
    expect(waiting(storage)).toBeNull();
    expect(reread("assessment")).toMatchObject({ back: 0, left: 0, refused: true });
    expect(shown.asides.assessment?.answers).toEqual(weight(60));
    storage.setItem = setItem;
    expect(reread("assessment")).toMatchObject({ back: 1, left: 0 });
    expect(copy("assessment")?.answers).toMatchObject(weight(60));
  });

  // 23 Dec 2026: the other window's automatic save deleted the copy they share, after this page had promised to list them.
  it("are listed also when another window of the same user has written over the copy, or deleted it", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const a = open(avni);
    const b = open(avni, a.storage);
    a.type("assessment", weight(60));
    b.saves.changed("assessment", viewOf(b.saves.woman()!, "assessment", { ...height(158), ...waist(80) }));
    await a.saves.flush();
    await b.saves.flush();
    expect(last(b.shown.states)).toMatch(/^assessment:conflict/);
    b.saves.changed("assessment", viewOf(b.saves.woman()!, "assessment", { ...height(159), ...waist(80) })); // typed after it, too
    a.type("assessment", weight(61));
    await a.saves.flush();
    expect(a.copy("assessment")).toBeNull();
    b.reread();
    expect(b.shown.asides.assessment?.answers).toEqual({ ...height(159), ...waist(80) });
  });

  // 23 Dec 2026: one window settled its list, and what the other had added to it since was on no page and in no copy.
  it("stay when another window of the same user types in or dismisses those it lists", async () => {
    const settle: Array<(page: Awaited<ReturnType<typeof clash>>) => unknown> = [
      ({ type, saves }) => (type("assessment", weight(60)), saves.flush()),
      ({ saves }) => saves.dismiss("assessment"),
    ];
    for (const settled of settle) {
      const a = await clash();
      const b = open(a.avni, a.storage);
      expect(b.shown.asides.assessment?.answers).toEqual(weight(60));
      a.type("assessment", waist(85));
      await a.saves.flush();
      b.type("assessment", given("assessment", "PS Hip circumference cm", 90));
      await b.saves.flush();
      expect(last(b.shown.states)).toMatch(/^assessment:conflict/);
      await settled(a);
      expect(a.shown.asides).toEqual({});
      b.reread();
      expect(b.shown.asides.assessment?.answers).toEqual(given("assessment", "PS Hip circumference cm", 90));
    }
  });

  // 23 Dec 2026: the other window had read the case in the second between this one's save and the colleague's that undid it.
  // It took the answer for saved, off the list they share, and no page and no copy had it any more.
  it("stay when another window of the same user began to read the case while Avni held them", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const a = open(avni);
    const b = open(avni, a.storage);
    a.type("assessment", weight(60));
    let reading = { of: asRead(avni), began: "" };
    a.settled.mockImplementationOnce(async () => {
      reading = { of: asRead(avni), began: new Date().toISOString() };
      vi.advanceTimersByTime(1000);
      avni.held[0] = byOther({ "PS Height cm": 158, "PS Waist circumference cm": 85 });
    });
    b.saves.closed();
    expect(await a.saves.submit("assessment", a.view("assessment"))).toMatchObject({ ok: false, stale: true });
    b.saves.opened(reading.of, reading.began);
    expect(b.shown.asides).toEqual({}); // as that reading has it, nothing is missing
    a.reread();
    expect(a.shown.asides.assessment).toMatchObject({ answers: weight(60), by: "dr.two" });
  });

  // 23 Dec 2026: a weight that had gone in came back as "not saved" once a colleague had corrected it.
  it("are not those that have gone in since, whatever a colleague makes of them later", async () => {
    const { avni, saves, shown, type, reread } = await clash({ "PS Height cm": 170, "PS Weight kg": 80 }, { ...weight(60), ...waist(90) });
    type("assessment", weight(60));
    await saves.flush();
    avni.held[0] = byOther({ ...avni.held[0].observations, "PS Weight kg": 62 }, "2026-12-23T09:00:00.000Z");
    reread();
    expect(shown.asides.assessment?.answers).toEqual(waist(90));
  });

  // 23 Dec 2026: a relative's record and the hospital the form had filled in, both saved, were listed as not saved. The
  // press that put back the one answer missing wrote them over a colleague's corrections.
  it("are not those Avni has and words another way: a hospital by its name, a record with its fields in another order", async () => {
    const relative = { ...coded("assessment", "PS Relative alive", "No"), ...given("assessment", "PS Relative age at death years", 61) } as Row;
    const avni = fakeAvni();
    const { saves, shown, type, reread } = open(avni);
    type("assessment", { ...height(158), ...given("assessment", "PS Relatives vital status", [relative]) });
    await saves.flush();
    const theirs = { "PS Institution": { "Mammography Centre": "KMCH" }, "PS Relatives vital status": [{ "PS Relative age at death years": 61, "PS Relative alive": "No" }, { "PS Relative alive": "Yes" }] };
    expect(avni.held[0].observations).toMatchObject({ "PS Institution": { "Mammography Centre": HOSPITAL.name }, "PS Relatives vital status": theirs["PS Relatives vital status"].slice(0, 1) });
    avni.held[0] = { ...avni.held[0], observations: { ...avni.held[0].observations, ...theirs }, audit: byOther({}).audit };
    type("assessment", waist(80));
    await saves.flush();
    reread();
    expect(shown.asides.assessment).toMatchObject({ by: "dr.two" });
    expect(shown.asides.assessment?.answers).toEqual(waist(80));
  });

  // 23 Dec 2026: at the second save after a discard, the hospital the new form had filled in passed for one the user had picked again.
  it("stay listed beside the hospital that a form begun again has filled in", async () => {
    const picked = given("assessment", "PS Institution", SECOND_HOSPITAL.uuid);
    const avni = fakeAvni([draftOf({ "PS Institution": { "Mammography Centre": HOSPITAL.name } })]);
    const area = [HOSPITAL, SECOND_HOSPITAL];
    const { saves, shown, type, reread } = open(avni, memoryStorage(), asRead(avni, area), area);
    type("assessment", picked);
    avni.held[0] = { ...draftOf({}), "External ID": "discarded-a" };
    await saves.flush();
    reread();
    for (const typed of [height(158), weight(60)]) {
      type("assessment", typed);
      await saves.flush();
    }
    expect(avni.held[1].observations).toMatchObject({ "PS Institution": { "Mammography Centre": HOSPITAL.name }, "PS Weight kg": 60 });
    expect(shown.asides.assessment?.answers).toEqual(picked);
  });

  // 23 Dec 2026: the page filled in the hospital she was referred to when it drew the form again, and took that for the user's newer answer.
  it("go back also when the form was drawn again since: a hospital that was picked goes by nothing the page fills in", async () => {
    const picked = given("assessment", "PS Institution", SECOND_HOSPITAL.uuid);
    const submitted = { "PS Assessment form status": "Submitted" };
    const avni = fakeAvni([draftOf({ ...submitted, "PS Height cm": 158 })]);
    const area = [HOSPITAL, SECOND_HOSPITAL];
    const { saves, copy, type, leave, reread, view } = open(avni, memoryStorage(), asRead(avni, area), area);
    type("assessment", picked);
    avni.held[0] = byOther({ ...submitted, "PS Height cm": 170 });
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, stale: true });
    reread();
    type("assessment", weight(60));
    leave("assessment");
    type("assessment", waist(80));
    expect(reread("assessment")).toEqual({ form: "assessment", update: true, back: 1, left: 0, newer: 0 });
    expect(copy("assessment")?.answers).toMatchObject({ ...picked, ...weight(60), ...waist(80) });
  });

  // 23 Dec 2026: the older answer took the place of the newer one, which was then nowhere.
  describe("and that the user has given again since", () => {
    const twice = () => clash({ "PS Height cm": 170, "PS Weight kg": 80 }, { ...weight(60), ...waist(90) });

    it("stay out of the form when the others go back", async () => {
      const { shown, storage, copy, type, reread } = await twice();
      type("assessment", weight(65));
      expect(reread("assessment")).toMatchObject({ back: 1, left: 0, newer: 1 });
      expect(copy("assessment")?.answers).toMatchObject({ ...weight(65), ...waist(90) });
      expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    });

    it("are not listed any more once the newer one is saved", async () => {
      const { saves, shown, storage, type, view, reread } = await twice();
      type("assessment", weight(65));
      await saves.flush();
      expect([shown.asides.assessment?.answers, waiting(storage)?.answers]).toEqual([waist(90), waist(90)]);
      type("assessment", { ...height(171), ...waist(91) });
      expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: true });
      reread();
      expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    });

    it("are still listed when the newer one was not saved", async () => {
      const { avni, saves, shown, type, view, reread } = await twice();
      type("assessment", weight(65));
      avni.patch.mockRejectedValueOnce(answered(403));
      expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false });
      reread();
      expect(shown.asides.assessment?.answers).toEqual({ ...weight(60), ...waist(90) });
    });
  });

  // 23 Dec 2026: after "Check for results" had taken the colleague's version in, all that was typed there went on being
  // noted as not saved, though it was.
  it("end with the look that takes in the form as somebody else saved it", async () => {
    const avni = fakeAvni([draftOf({ "PS Weight kg": 65 })]);
    const { saves, shown, storage, type } = open(avni);
    type("assessment", weight(70));
    avni.held[0] = byOther({ "PS Weight kg": 80 });
    await saves.flush();
    expect(waiting(storage)?.answers).toEqual(weight(70));
    type("assessment", weight(65));
    expect(saves.refresh((w) => withSaved(w, "assessment", avni.held[0]))).toBe(true);
    expect(shown.asides.assessment).toMatchObject({ answers: weight(65), by: "dr.two" }); // the last one given
    saves.dismiss("assessment");
    type("assessment", { ...height(160), ...weight(80) });
    await saves.flush();
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 160 });
    expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
  });

  it("are listed after an Update that was refused, whatever became of the copy", async () => {
    const submitted = { "PS Assessment form status": "Submitted", "PS Height cm": 158 };
    const avni = fakeAvni([draftOf(submitted)]);
    const { saves, shown, storage, type, view, reread } = open(avni);
    type("assessment", weight(60));
    avni.held[0] = byOther({ ...submitted, "PS Height cm": 170 });
    storage.clear();
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, stale: true });
    reread();
    expect(shown.asides.assessment).toMatchObject({ answers: weight(60), by: "dr.two" });
  });

  // 23 Dec 2026: "saved", and what a colleague's save or discard at the same moment had undone was gone.
  it("are listed after a submit that a colleague's save at the same moment undid", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, type, view, settled, reread } = open(avni);
    type("assessment", weight(60));
    settled.mockImplementationOnce(async () => void (avni.held[0] = byOther({ "PS Height cm": 158, "PS Waist circumference cm": 85 })));
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, stale: true, why: "This form was saved by dr.two" });
    reread();
    expect(shown.asides.assessment).toMatchObject({ answers: weight(60), by: "dr.two" });
  });

  // 24 Dec 2026, in the random runs: the list held only what was given since the last automatic save. A colleague's save
  // that had been long on its way had written over the answers of that one too, and nobody was told.
  describe("are all those given since the case was read, when a colleague's save crossed the last one", () => {
    const [before, theirs] = [{ "PS Height cm": 150, "PS Weight kg": 50 }, { "PS Waist circumference cm": 90 }];
    /** Height goes in with an automatic save and weight with the next one, or with a submit. Avni holds `left` when it is asked then. */
    async function crossing(by: "draft" | "submit", left: Record<string, unknown>) {
      const avni = fakeAvni([draftOf(before)]);
      const page = open(avni);
      page.type("assessment", height(158));
      await page.saves.flush();
      expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 158, "PS Weight kg": 50 });
      page.type("assessment", weight(60));
      page.settled.mockImplementationOnce(async () => void (avni.held[0] = byOther(left)));
      if (by === "draft") await page.saves.flush();
      else expect(await page.saves.submit("assessment", page.view("assessment"))).toMatchObject({ ok: false, stale: true });
      return page;
    }
    const listed = (page: Awaited<ReturnType<typeof crossing>>) => {
      page.reread();
      return page.shown.asides.assessment;
    };

    it("and Avni has none of them", async () => {
      for (const by of ["draft", "submit"] as const) {
        expect(listed(await crossing(by, { ...before, ...theirs }))).toMatchObject({ answers: { ...height(158), ...weight(60) }, by: "dr.two" });
      }
    });

    it("less those that are in", async () => {
      expect(listed(await crossing("draft", { ...before, ...theirs, "PS Weight kg": 60 }))?.answers).toEqual(height(158));
      expect(listed(await crossing("submit", { ...before, ...theirs, "PS Height cm": 158 }))?.answers).toEqual(weight(60));
    });

    it("also when one more is given after that, on the page as it stands", async () => {
      const page = await crossing("draft", { ...before, ...theirs });
      page.type("assessment", waist(95));
      expect(listed(page)?.answers).toEqual({ ...height(158), ...weight(60), ...waist(95) });
    });

    it("and none that a colleague gave, which this page had taken in", async () => {
      const avni = fakeAvni([draftOf(before)]);
      const { saves, shown, type, settled, reread } = open(avni);
      avni.held[0] = byOther({ ...before, "PS Waist circumference cm": 85 });
      expect(saves.refresh((w) => withSaved(w, "assessment", avni.held[0]))).toBe(true);
      type("assessment", weight(60));
      settled.mockImplementationOnce(async () => void (avni.held[0] = byOther({ ...before, ...theirs })));
      await saves.flush();
      reread();
      expect(shown.asides.assessment?.answers).toEqual(weight(60));
    });
  });

  // What a colleague changes after having seen it is theirs to change: only what was not saved is listed then.
  it("are only those given since the last automatic save when a colleague has saved the form after that one", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 150 })]);
    const { saves, shown, type, reread } = open(avni);
    type("assessment", height(158));
    await saves.flush();
    avni.held[0] = byOther({ "PS Height cm": 155 });
    type("assessment", weight(60));
    await saves.flush();
    reread();
    expect(shown.asides.assessment?.answers).toEqual(weight(60));
  });

  // 23 Dec 2026: the case was read between a save and its second look, so what that look found was told to nobody.
  it("are listed when the case is read afresh while a save on its way is being undone", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, type, settled } = open(avni);
    let undone = () => {};
    settled.mockImplementationOnce(() => new Promise<void>((done) => (undone = done)));
    type("assessment", weight(60));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(avni.held[0].observations).toMatchObject({ "PS Weight kg": 60 });
    let mayRead = false;
    const closed = (async () => {
      await saves.closed();
      mayRead = true;
    })();
    await vi.advanceTimersByTimeAsync(0);
    expect(mayRead).toBe(false);
    avni.held[0] = byOther({ "PS Height cm": 158, "PS Waist circumference cm": 85 });
    undone();
    await closed;
    saves.opened(asRead(avni));
    expect(shown.asides.assessment).toMatchObject({ answers: weight(60), by: "dr.two" });
  });

  describe("when a colleague discarded the draft", () => {
    const discarded = () => ({ ...byOther({ "PS Assessment form status": "Draft" }), "External ID": "discarded-a" }) as EncounterApiResponse;
    const begunAnew = (observations: Record<string, unknown>, by = "dr.two") => {
      const visit = { ...byOther(observations, "2026-12-22T09:30:00.000Z"), ID: "b" };
      return { ...visit, audit: { ...visit.audit, "Created by": by } } as EncounterApiResponse;
    };
    /** Waist typed on a draft that a colleague throws away, and the case opened again. `then`: what they begin instead. */
    const gone = async (then: EncounterApiResponse[] = [], had: Record<string, unknown> = { "PS Height cm": 158, "PS Weight kg": 60 }) => {
      const avni = fakeAvni([draftOf(had)]);
      const page = open(avni);
      avni.held.splice(0, 1, discarded(), ...then);
      page.type("assessment", waist(80));
      await page.saves.flush();
      page.reread();
      return { avni, ...page };
    };

    it("come with what else was on it, and all of it goes back into the empty form", async () => {
      const { avni, saves, shown, storage, type, reread } = await gone();
      expect(last(shown.states)).toBe("assessment:conflict (This form was discarded or deleted)");
      expect(shown.asides.assessment).toMatchObject({ answers: waist(80), rest: { ...height(158), ...weight(60) }, by: null });
      expect(reread("assessment")).toMatchObject({ back: 3, left: 0, whole: true });
      type("assessment", {});
      await saves.flush();
      expect(avni.held[1].observations).toMatchObject({ "PS Height cm": 158, "PS Weight kg": 60, "PS Waist circumference cm": 80 });
      expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    });

    // 23 Dec 2026: one press wrote the draft that was thrown away, as the user's own answers, over the form begun anew.
    // Then only the last answer was listed, as kept out by a colleague's save, and the others were named nowhere.
    it("go back alone when they have begun the form anew, and what else was on it stays listed, to be read only", async () => {
      const { saves, shown, storage, copy, type, reread } = await gone([begunAnew({ "PS Height cm": 170, "PS Weight kg": 80 })]);
      expect(last(shown.states)).toBe("assessment:conflict (This form was replaced by another one, begun by dr.two,)");
      const old = { ...height(158), ...weight(60) };
      expect(shown.asides.assessment).toMatchObject({ answers: waist(80), rest: old, by: null, anew: "dr.two" });
      expect(reread("assessment")).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0, anew: "dr.two" });
      expect(copy("assessment")?.answers).toMatchObject({ ...height(170), ...weight(80), ...waist(80) });
      expect([shown.asides.assessment, waiting(storage)]).toMatchObject([{ answers: {}, rest: old }, { answers: {}, rest: old }]);
      expect(asideMarks(storage, scope).size).toBe(0);
      // An answer given again by hand is not listed any more once it is saved.
      type("assessment", weight(61));
      await saves.flush();
      expect(shown.asides.assessment?.rest).toEqual(height(158));
      saves.dismiss("assessment");
      expect([shown.asides, waiting(storage)]).toEqual([{}, null]);
    });

    // 23 Dec 2026: it had been thrown away for a report of another woman, which went back with the one added beside it.
    it("go back alone, of files too, when one was added to those on it", async () => {
      const reports = (...names: string[]) => given("imaging", "PS Mammogram report", names.map((name) => `https://s3/${name}.pdf`));
      const draft = (ID: string, more: Record<string, unknown> = {}) =>
        ({ ...made("imaging", ID, "2026-12-02T05:00:00.000Z", { "PS Imaging form status": "Draft", "PS Imaging performed": "Mammogram", ...more }), audit: { "Last modified at": `2026-12-22T09:00:0${ID.length}.000Z`, "Last modified by": "dr.two", "Created by": "dr.two" } }) as EncounterApiResponse;
      for (const already of [true, false]) {
        const avni = fakeAvni([draft("i", { "PS Mammogram report": ["https://s3/old.pdf"] })]);
        const { saves, shown, type, reread } = open(avni);
        type("imaging", reports("old", "mine"));
        avni.held.splice(0, 1, { ...draft("i"), "External ID": "discarded-i", observations: {} }, ...(already ? [draft("again")] : []));
        await saves.flush();
        reread();
        expect(shown.asides.imaging).toMatchObject({ answers: reports("mine"), rest: reports("old") });
        if (!already) avni.held.push(draft("again")); // begun while they were listed
        const became = reread("imaging")!;
        expect(became).toMatchObject({ back: 1, anew: "dr.two" });
        type("imaging", {});
        await saves.flush();
        expect(avni.held[1].observations["PS Mammogram report"]).toEqual(["https://s3/mine.pdf"]);
        expect(shown.asides.imaging).toMatchObject({ answers: {}, rest: reports("old") });
      }
    });

    it("come with it, too, when the draft was begun on this page", async () => {
      const avni = fakeAvni();
      const { saves, shown, type, reread } = open(avni);
      type("assessment", { ...height(158), ...weight(60) });
      await saves.flush();
      avni.held.splice(0, 1, { ...avni.held[0], "External ID": "discarded-a", observations: {} }, begunAnew({ "PS Height cm": 170 }));
      type("assessment", waist(80));
      await saves.flush();
      reread();
      expect(shown.asides.assessment).toMatchObject({ answers: waist(80), rest: { ...height(158), ...weight(60) }, anew: "dr.two" });
    });

    it("go back alone, too, when they did both while an automatic save was on its way", async () => {
      const avni = fakeAvni([draftOf({})]);
      const { saves, shown, type, settled, reread } = open(avni);
      type("assessment", height(158));
      await saves.flush();
      type("assessment", weight(60));
      settled.mockImplementationOnce(async () => void avni.held.splice(0, 1, discarded(), begunAnew({ "PS Height cm": 170 })));
      await saves.flush();
      reread();
      expect(shown.asides.assessment).toMatchObject({ answers: weight(60), rest: height(158), anew: "dr.two" });
    });

    // 23 Dec 2026: two people under one login. What one had thrown away as the wrong woman's was offered to the other, for the form begun again.
    it("go back alone, too, when it was begun anew under the user's own login elsewhere, before the case was opened again", async () => {
      const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
      const { saves, shown, type, reread } = open(avni);
      avni.held[0] = discarded();
      type("assessment", waist(80));
      await saves.flush();
      avni.held.push(begunAnew({ "PS Weight kg": 80 }, "dr.one"));
      reread();
      expect(shown.asides.assessment).toMatchObject({ answers: waist(80), rest: height(158), anew: "dr.one" });
      expect(reread("assessment")).toMatchObject({ back: 1, anew: "dr.one" });
      type("assessment", {});
      await saves.flush();
      expect(avni.held[1].observations).toMatchObject({ "PS Weight kg": 80, "PS Waist circumference cm": 80 });
      expect(avni.held[1].observations).not.toHaveProperty("PS Height cm");
      expect(shown.asides.assessment).toMatchObject({ answers: {}, rest: height(158), anew: "dr.one" });
    });

    it("stay to be read only when a colleague's save keeps out one more answer on the form their own login has begun elsewhere", async () => {
      const { avni, saves, shown, type, reread } = await gone([begunAnew({ "PS Weight kg": 80 }, "dr.one")], { "PS Height cm": 158 });
      const { audit, ...anew } = avni.held[1];
      avni.held[1] = { ...anew, audit: { ...audit, "Last modified at": "2026-12-22T11:00:00.000Z" } };
      type("assessment", weight(61));
      await saves.flush();
      reread();
      expect(shown.asides.assessment).toMatchObject({ answers: { ...waist(80), ...weight(61) }, rest: height(158), anew: "dr.one" });
      expect(reread("assessment")).toMatchObject({ back: 2, anew: "dr.one" });
    });

    // 23 Dec 2026: the list was offered as a whole, and the one press put back a single answer and took the list away.
    it("are said to have gone back alone when a colleague has begun the form anew while they were listed", async () => {
      const { avni, shown, reread } = await gone();
      expect(shown.asides.assessment?.anew).toBeUndefined();
      avni.held.push(begunAnew({ "PS Height cm": 170 }));
      const became = reread("assessment")!;
      expect(became).toEqual({ form: "assessment", update: false, back: 1, left: 0, newer: 0, anew: "dr.two" });
      expect(putBackNote(became).text).toContain("because dr.two has begun this one again");
      expect(shown.asides.assessment).toMatchObject({ answers: {}, rest: { ...height(158), ...weight(60) } });
    });

    it("may go back with what else was on it when the user has begun the form again, and alone when a colleague has", async () => {
      const { avni, saves, shown, storage, copy, type, reread } = await gone();
      type("assessment", height(171));
      await saves.flush();
      expect(shown.asides.assessment).toMatchObject({ answers: waist(80), rest: weight(60) });
      expect(reread("assessment")).toMatchObject({ back: 2 });
      expect(copy("assessment")?.answers).toMatchObject({ ...height(171), ...weight(60), ...waist(80) });

      const other = await gone();
      other.avni.held.push(begunAnew({ "PS Height cm": 170 }));
      other.reread();
      expect(other.shown.asides.assessment).toMatchObject({ answers: waist(80), rest: { ...height(158), ...weight(60) }, anew: "dr.two" });
      expect([avni.held.length, waiting(storage)]).toEqual([2, null]);
    });

    // 23 Dec 2026: the hospital's name took the place of the one filled in, and a form was submitted without a hospital.
    it("leave the hospital that the new form has filled in", async () => {
      const { avni, saves, shown, type, reread } = await gone([], { "PS Height cm": 158, "PS Institution": { "Mammography Centre": "Devanahalli MC" } });
      expect(shown.asides.assessment?.rest).toEqual(height(158));
      reread("assessment");
      type("assessment", {});
      await saves.flush();
      expect(avni.held[1].observations).toMatchObject({ "PS Height cm": 158, "PS Waist circumference cm": 80, "PS Institution": { "Mammography Centre": "Devanahalli MC" } });
    });
  });

  // 23 Dec 2026: an answer set back to what the form had was no change any more, and the one before it stayed listed.
  it("are the last ones given: one set back to what the form had stays among them, one taken back altogether does not", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158, "PS Weight kg": 60 })]);
    const { saves, shown, type, view, reread } = open(avni);
    avni.held[0] = byOther({ "PS Height cm": 170, "PS Weight kg": 80, "PS Waist circumference cm": 85 });
    type("assessment", { ...height(159), ...weight(61), ...waist(90) });
    await saves.flush();
    type("assessment", height(158));
    type("assessment", given("assessment", "PS Waist circumference cm", undefined));
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, stale: true });
    reread();
    expect(shown.asides.assessment?.answers).toEqual({ ...height(158), ...weight(61) });
  });

  // Found in a test on 23 Dec 2026: a BI-RADS picked by mistake reached Avni in a save whose answer was lost. She had set
  // it right by then, and a colleague saved the form. To the page, which knew nothing of that save, hers was no change:
  // it was listed nowhere, and the wrong one stayed.
  describe("are also one set right after it had gone out, whose save got no answer", () => {
    const wrong = async (form: Record<string, unknown> = {}) => {
      const avni = fakeAvni([draftOf({ "PS Weight kg": 80, ...form })]);
      const page = open(avni);
      page.loseNext();
      page.type("assessment", weight(800));
      return { avni, ...page };
    };
    /** She sets it right, a colleague saves the same form, and the line is back. */
    const setRight = ({ avni, line, type }: Awaited<ReturnType<typeof wrong>>) => {
      type("assessment", weight(80));
      avni.held[0] = byOther({ ...avni.held[0].observations, "PS Height cm": 170 });
      line.down = false;
    };

    it("on a draft, while the page stays open", async () => {
      const page = await wrong();
      await page.saves.flush();
      expect(page.avni.held[0].observations).toMatchObject({ "PS Weight kg": 800 });
      setRight(page);
      await page.saves.flush();
      expect(last(page.shown.states)).toMatch(/^assessment:conflict/);
      page.reread();
      expect(page.shown.asides.assessment?.answers).toEqual(weight(80));
      expect(page.reread("assessment")).toMatchObject({ back: 1 });
      page.type("assessment", {});
      await page.saves.flush();
      expect(page.avni.held[0].observations).toMatchObject({ "PS Height cm": 170, "PS Weight kg": 80 });
    });

    it("on a draft, when the tab was closed meanwhile", async () => {
      const page = await wrong();
      await page.saves.flush();
      setRight(page);
      expect(open(page.avni, page.storage).shown.asides.assessment?.answers).toEqual(weight(80));
    });

    it("on a submitted form", async () => {
      const page = await wrong({ "PS Assessment form status": "Submitted" });
      expect(await page.saves.submit("assessment", page.view("assessment"))).toMatchObject({ ok: false, unsure: true });
      setRight(page);
      expect(await page.saves.submit("assessment", page.view("assessment"))).toMatchObject({ ok: false, stale: true });
      page.reread();
      expect(page.shown.asides.assessment?.answers).toEqual(weight(80));
    });
  });

  // Found in a test on 23 Dec 2026: the second report took the place of the first in the list, and the first was lost.
  describe("are, when the form is refused twice with a file added each time", () => {
    const reports = (...names: string[]) => given("imaging", "PS Mammogram report", names.length ? names.map((name) => `https://s3/${name}.pdf`) : undefined);
    const colleague = (birads: string, on: string) =>
      ({ ...made("imaging", "i", "2026-12-02T05:00:00.000Z", { "PS Imaging form status": "Draft", "PS Imaging performed": "Mammogram", "PS Mammogram BI-RADS": birads }), audit: { "Last modified at": on, "Last modified by": "dr.two" } }) as EncounterApiResponse;
    const refusedTwice = async () => {
      const avni = fakeAvni([colleague("BI-RADS 1", "2026-12-22T08:00:00.000Z")]);
      const page = open(avni);
      avni.held[0] = colleague("BI-RADS 2", "2026-12-22T09:00:00.000Z");
      page.type("imaging", reports("first"));
      await page.saves.flush();
      page.reread();
      avni.held[0] = colleague("BI-RADS 3", "2026-12-22T10:00:00.000Z");
      page.type("imaging", reports("second"));
      await page.saves.flush();
      return { avni, ...page };
    };

    it("both files, and both go back", async () => {
      const { avni, saves, shown, type, reread } = await refusedTwice();
      reread();
      expect(shown.asides.imaging?.answers).toEqual(reports("first", "second"));
      expect(reread("imaging")).toMatchObject({ back: 1, left: 0 });
      type("imaging", {});
      await saves.flush();
      expect(avni.held[0].observations).toMatchObject({ "PS Mammogram BI-RADS": "BI-RADS 3", "PS Mammogram report": ["https://s3/first.pdf", "https://s3/second.pdf"] });
    });

    it("only the second once the first was left out", async () => {
      const { saves, shown, reread } = await refusedTwice();
      saves.dismiss("imaging");
      reread();
      expect(shown.asides.imaging?.answers).toEqual(reports("second"));
    });

    it("less each one that is taken off that form again", async () => {
      const { storage, type } = await refusedTwice();
      const listed = () => loadAside(storage, scope, "s", "imaging")?.answers;
      type("imaging", reports("second", "third"));
      expect(listed()).toEqual(reports("first", "second", "third"));
      type("imaging", reports("third"));
      expect(listed()).toEqual(reports("first", "third"));
      type("imaging", reports());
      expect(listed()).toEqual(reports("first"));
    });
  });

  it("are also those given while the refused save was on its way", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, storage, type, reread } = open(avni);
    avni.held[0] = byOther({ "PS Height cm": 170 });
    type("assessment", weight(60));
    const sending = saves.flush();
    type("assessment", given("assessment", "PS Waist circumference cm", 80));
    storage.clear(); // the copy has them too
    await sending;
    reread();
    expect(shown.asides.assessment?.answers).toEqual({ ...weight(60), ...given("assessment", "PS Waist circumference cm", 80) });
  });

  // The same user's other window took the copy over, so coming back to the form showed it without them.
  it("stay when the form is drawn again without them and one more answer is given", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, storage, type, reread } = open(avni);
    avni.held[0] = byOther({ "PS Height cm": 170 });
    type("assessment", weight(60));
    await saves.flush();
    expect(open(avni, storage).copy("assessment")).toBeNull();
    saves.changed("assessment", viewOf(saves.woman()!, "assessment", { ...height(158), ...given("assessment", "PS Waist circumference cm", 80) }));
    reread();
    expect(shown.asides.assessment?.answers).toEqual({ ...weight(60), ...given("assessment", "PS Waist circumference cm", 80) });
  });

  it("go on naming who kept them out, whoever saves the form after that", async () => {
    const { saves, shown, type } = await clash();
    type("assessment", height(171));
    await saves.flush();
    expect(saves.woman()!.submitted.assessment!.audit!["Last modified by"]).toBe("dr.one");
    expect(asideNote("assessment", shown.asides.assessment!, "dr.one")).toContain("because dr.two saved the form before they were sent.");
  });

  it("stay when those listed before are dismissed", async () => {
    const { avni, saves, shown, type, storage } = await clash();
    avni.held[0] = byOther({ "PS Height cm": 172 }, "2026-12-22T11:00:00.000Z");
    type("assessment", height(150));
    await saves.flush();
    saves.dismiss("assessment");
    expect(shown.asides).toEqual({});
    expect(waiting(storage)?.answers).toEqual(height(150));
  });

  it("are dismissed for good", async () => {
    const { avni, saves, shown, storage } = await clash();
    saves.dismiss("assessment");
    expect(shown.asides).toEqual({});
    expect(open(avni, storage).shown.asides).toEqual({});
  });

  it("are left alone by putting back or dismissing another form's", async () => {
    const { saves, shown, reread } = await clash();
    saves.dismiss("imaging");
    expect(reread("imaging")).toBeNull();
    expect(Object.keys(shown.asides)).toEqual(["assessment"]);
  });
});

describe("the clinician visit a submitted assessment leads to", () => {
  const submitted = draftOf({ "PS Assessment form status": "Submitted", "PS Height cm": 158 });
  const cancelled = { ...made("clinician", "c", "2026-12-02T06:00:00.000Z", {}), "Encounter date time": null, "Cancel date time": "2026-12-05T06:00:00.000Z" } as EncounterApiResponse;

  it("is booked at the first submit, not at a draft before it", async () => {
    const { saves, type, schedule, view } = open(fakeAvni());
    type("assessment", height(158));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(schedule).not.toHaveBeenCalled();
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: true });
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it("is not booked twice when the page knows of one and Avni cannot be asked again", async () => {
    const avni = fakeAvni();
    const read = asRead(avni);
    const booked = { ...made("clinician", "c", "2026-12-02T06:00:00.000Z", {}), "Encounter date time": null } as EncounterApiResponse;
    const page = open(avni, memoryStorage(), { ...read, booked: { ...read.booked, clinician: booked } });
    const real = avni.visitsNow.getMockImplementation()!;
    avni.visitsNow.mockImplementation((of) => (of === "clinician" ? Promise.reject(lostReply()) : real(of)));
    page.type("assessment", height(158));
    expect(await page.saves.submit("assessment", page.view("assessment"))).toMatchObject({ ok: true });
    expect(page.schedule).not.toHaveBeenCalled();
  });

  it("is booked at the next update when there is none, unless it was called off", async () => {
    for (const [held, booked] of [[[submitted], 1], [[submitted, cancelled], 0]] as const) {
      const avni = fakeAvni([...held]);
      const read = asRead(fakeAvni([submitted]));
      const page = open(avni, memoryStorage(), { ...read, visits: { ...read.visits, clinician: held.slice(1) } });
      page.type("assessment", height(160));
      expect(await page.saves.submit("assessment", page.view("assessment"))).toMatchObject({ ok: true });
      expect(page.schedule).toHaveBeenCalledTimes(booked);
    }
  });

  it("can be booked by itself, and says why not", async () => {
    const { saves, schedule } = open(fakeAvni([submitted]));
    expect(await saves.bookReview()).toBeNull();
    expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ subjectId: "w", encounterType: expect.objectContaining({ name: "Breast Clinician Assessment" }) }));
    schedule.mockRejectedValueOnce(new Error("notInThisUsersCatchment"));
    expect(await saves.bookReview()).toBe("The clinician visit could not be booked (she lives outside your area in Avni). The review can still be filled in here.");
  });
});

// SF016, GP032: a wrong change came back at every opening, and a draft on the wrong woman's case stayed there.
describe("discarding", () => {
  it("changes to a submitted form forgets them here and sends nothing", async () => {
    const avni = fakeAvni([draftOf({ "PS Assessment form status": "Submitted", "PS Height cm": 158 })]);
    const { saves, copy, type, reread } = open(avni);
    type("assessment", height(170));
    expect(await saves.discard("assessment")).toEqual({ ok: true });
    expect(copy("assessment")).toBeNull();
    reread();
    await saves.flush();
    expect([avni.create.mock.calls.length, avni.patch.mock.calls.length, avni.visitsNow.mock.calls.length]).toEqual([0, 0, 0]);
  });

  describe("changes to a submitted form after an update that got no answer", () => {
    const updated = async () => {
      const avni = fakeAvni([draftOf({ "PS Assessment form status": "Submitted", "PS Height cm": 158 })]);
      const page = open(avni);
      page.type("assessment", height(170));
      return { avni, ...page };
    };

    it("looks for it in Avni, and shows it when it had gone in", async () => {
      const { avni, saves, shown, line, copy, type, view, loseNext, reread, invalidate } = await updated();
      loseNext();
      expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, unsure: true });
      type("assessment", weight(60));
      line.down = false;
      invalidate.mockClear();
      expect(await saves.discard("assessment")).toMatchObject({ ok: false, stale: true, message: expect.stringContaining("had been saved after all") });
      expect(invalidate).toHaveBeenCalled();
      expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 170 });
      reread();
      expect([copy("assessment"), shown.asides]).toEqual([null, {}]);
    });

    it("keeps them while Avni cannot be asked", async () => {
      const { saves, copy, view, loseNext } = await updated();
      loseNext();
      await saves.submit("assessment", view("assessment"));
      expect(await saves.discard("assessment")).toEqual({ ok: false, message: expect.stringContaining("Avni could not be asked") });
      expect(copy("assessment")).toMatchObject({ answers: height(170), sent: expect.anything() });
    });

    it("forgets them when it had not gone in", async () => {
      const { avni, saves, copy, view } = await updated();
      avni.patch.mockRejectedValueOnce(lostReply());
      expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, unsure: true });
      expect(await saves.discard("assessment")).toEqual({ ok: true });
      expect(copy("assessment")).toBeNull();
    });
  });

  // 23 Dec 2026: the answers had been set aside when the save was refused, and were listed as not saved after the discard.
  it("a draft that a colleague had discarded leaves nothing set aside but what was listed before", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158, "PS Weight kg": 60 })]);
    const { saves, shown, storage, type, reread } = open(avni);
    const gone = { ...draftOf({}), "External ID": "discarded-a" };
    avni.held[0] = gone;
    type("assessment", height(160));
    await saves.flush();
    expect(last(shown.states)).toMatch(/^assessment:conflict/);
    expect(await saves.discard("assessment")).toEqual({ ok: true });
    reread();
    expect([shown.asides, loadAside(storage, scope, "s", "assessment")]).toEqual([{}, null]);

    avni.held.push(draftOf({ "PS Height cm": 170 }));
    reread();
    type("assessment", weight(70));
    avni.held[1] = { ...draftOf({ "PS Height cm": 171 }), audit: { "Last modified at": "2026-12-22T11:00:00.000Z", "Last modified by": "dr.two" } };
    await saves.flush();
    reread();
    expect(shown.asides.assessment?.answers).toEqual(weight(70));
    avni.held[1] = gone;
    type("assessment", height(172));
    await saves.flush();
    expect(await saves.discard("assessment")).toEqual({ ok: true });
    reread();
    expect(shown.asides.assessment?.answers).toEqual(weight(70));
  });

  it("a draft that a colleague has saved since is refused, and what was changed here is listed beside theirs", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, shown, type, reread } = open(avni);
    type("assessment", weight(60));
    avni.held[0] = { ...draftOf({ "PS Height cm": 170 }), audit: { "Last modified at": "2026-12-22T11:00:00.000Z", "Last modified by": "dr.two" } };
    expect(await saves.discard("assessment")).toMatchObject({ ok: false, stale: true });
    reread();
    expect(shown.asides.assessment).toMatchObject({ answers: weight(60), by: "dr.two" });
  });

  it("a draft waits for the save on its way, empties it in Avni, and the next answers start a form of their own", async () => {
    const avni = fakeAvni();
    const land = landing(avni);
    const { saves, copy, type, reread, invalidate } = open(avni);
    type("assessment", height(158));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    type("assessment", weight(60));
    const discarded = saves.discard("assessment");
    land();
    expect(await discarded).toEqual({ ok: true });
    expect(copy("assessment")).toBeNull();
    expect(invalidate).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(avni.held.map((v) => v.observations)).toEqual([{ "PS Assessment form status": "Draft" }]);
    reread();
    type("assessment", height(170));
    await saves.flush();
    expect(avni.held.map((v) => [v["External ID"], v.observations?.["PS Height cm"]])).toEqual([
      ["discarded-new-1", undefined],
      ["breast-assessment-s", 170],
    ]);
  });

  it("a review that was never sent asks Avni nothing", async () => {
    const avni = fakeAvni();
    const { saves, copy, type } = open(avni);
    type("clinician", notes("wrong woman"));
    expect(await saves.discard("clinician")).toEqual({ ok: true });
    expect([copy("clinician"), avni.visitsNow.mock.calls.length]).toEqual([null, 0]);
  });

  it("a draft whose only save got no answer looks for it in Avni", async () => {
    const avni = fakeAvni();
    const { saves, line, copy, type, loseNext, invalidate } = open(avni);
    loseNext();
    type("assessment", height(158));
    await saves.flush();
    line.down = false;
    invalidate.mockClear();
    expect(await saves.discard("assessment")).toEqual({ ok: true });
    expect([copy("assessment"), avni.held[0]["External ID"]]).toEqual([null, "discarded-new-1"]);
    expect(invalidate).toHaveBeenCalled();
  });

  it("does nothing once the case was read afresh while it waited", async () => {
    const avni = fakeAvni();
    const land = landing(avni);
    const { saves, type, reread } = open(avni);
    type("assessment", height(158));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    const discarded = saves.discard("assessment");
    reread();
    land();
    expect(await discarded).toBeNull();
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 158 });
  });

  it("that fails leaves the answers, and goes on saving them", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, copy, type } = open(avni);
    type("assessment", weight(60));
    avni.patch.mockRejectedValueOnce(answered(500));
    expect(await saves.discard("assessment")).toMatchObject({ ok: false });
    expect(copy("assessment")).toMatchObject({ answers: weight(60) });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.held[0].observations).toMatchObject({ "PS Height cm": 158, "PS Weight kg": 60 });
  });
});

describe("a submit", () => {
  it("waits for the draft on its way, and builds on the visit it made", async () => {
    const avni = fakeAvni();
    const { saves, type, view } = open(avni);
    const land = landing(avni);
    type("assessment", height(158));
    void saves.flush();
    const submitting = saves.submit("assessment", view("assessment"));
    await vi.advanceTimersByTimeAsync(0);
    expect(avni.create).toHaveBeenCalledTimes(1);
    land();
    expect(await submitting).toEqual({ ok: true, warning: null });
    expect(avni.held.map((v) => v.observations?.["PS Assessment form status"])).toEqual(["Submitted"]);
    expect([avni.create.mock.calls.length, avni.patch.mock.calls.length]).toEqual([1, 1]);
  });

  it("does nothing when the case was read afresh while it waited", async () => {
    const avni = fakeAvni();
    const { saves, type, view } = open(avni);
    type("assessment", height(158));
    const submitting = saves.submit("assessment", view("assessment"));
    saves.closed();
    saves.opened(womanWith({}));
    expect(await submitting).toBeNull();
    expect(avni.held).toEqual([]);
  });

  // The case is opened before the results are saved (submit.ts, reopenCase), so it is open even when these do not go in.
  it("of results on a completed case shows the case as open again, also when the results are then refused", async () => {
    const review = made("clinician", "c", "2026-12-04T05:00:00.000Z", { "PS Clinician form status": "Submitted", "PS Final diagnosis": "Benign", "PS Case status": "Completed" });
    const imaging = made("imaging", "i", "2026-12-03T05:00:00.000Z", { "PS Imaging form status": "Submitted", "PS Imaging performed": "Ultrasound", "PS Ultrasound BI-RADS": "BI-RADS 2" });
    const avni = fakeAvni([review, imaging]);
    const { saves, shown, type, view } = open(avni);
    type("imaging", coded("imaging", "PS Ultrasound BI-RADS", "BI-RADS 4"));
    const real = avni.patch.getMockImplementation()!;
    avni.patch.mockImplementation((uuid, body) => (uuid === "i" ? Promise.reject(answered(400)) : real(uuid, body)));
    expect(await saves.submit("imaging", view("imaging"))).toMatchObject({ ok: false });
    expect(shown.woman!.submitted.clinician?.observations).toMatchObject({ "PS Case status": "Open" });
  });

  // Signing out names every form this browser has a copy of, as answers it would delete.
  it("that Avni refuses leaves a copy only of what Avni does not have", async () => {
    const avni = fakeAvni([draftOf({ "PS Height cm": 158 })]);
    const { saves, copy, type, view } = open(avni);
    const refused = async () => {
      avni.patch.mockRejectedValueOnce(answered(400));
      expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false });
    };
    type("assessment", weight(60));
    await refused();
    expect(copy("assessment")).toMatchObject({ answers: weight(60) });
    await saves.flush();
    await refused();
    expect(copy("assessment")).toBeNull();
  });

  it("that fails lets the automatic saves go on", async () => {
    const avni = fakeAvni();
    avni.create.mockRejectedValueOnce(answered(500));
    const { saves, type, view } = open(avni);
    type("assessment", height(158));
    expect(await saves.submit("assessment", view("assessment"))).toMatchObject({ ok: false, retry: true });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(avni.held.map((v) => v.observations?.["PS Assessment form status"])).toEqual(["Draft"]);
  });
});

// 22 Dec 2026: with every answer in Avni already, a submit left nothing in this browser to be asked about at Sign out.
describe("what the user asked for and is on its way", () => {
  /** Avni takes the next change in when told to. */
  const holdPatch = (avni: Avni) => {
    const real = avni.patch.getMockImplementation()!;
    let land = () => {};
    avni.patch.mockImplementationOnce(async (...args) => {
      await new Promise<void>((done) => (land = done));
      return real(...args);
    });
    return () => land();
  };

  it("is waited for by whoever leaves the case, opens it next or signs out", async () => {
    const avni = fakeAvni();
    const { saves, copy, type, view } = open(avni);
    type("assessment", height(158));
    await saves.flush();
    expect([copy("assessment"), saves.errand(), saves.idle()]).toEqual([null, null, true]);
    const land = holdPatch(avni);
    const submitting = saves.submit("assessment", view("assessment"));
    const errand = saves.errand();
    const ended: string[] = [];
    void saves.flush().then(() => ended.push("flush"));
    void saves.stop().then(() => ended.push("stop"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect([saves.idle(), ended]).toEqual([false, []]);
    land();
    expect(await submitting).toMatchObject({ ok: true });
    expect(await errand).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect([saves.errand(), saves.idle(), ended.sort()]).toEqual([null, true, ["flush", "stop"]]);
  });

  it("is a submit, a discard, a booking and what the page itself does, and tells whether it went in", async () => {
    const avni = fakeAvni([draftOf({ "PS Assessment form status": "Submitted", "PS Height cm": 158 })]);
    const { saves, type, view, schedule } = open(avni);
    const went = async (work: Promise<unknown>) => {
      const errand = saves.errand();
      await work;
      return errand;
    };
    type("assessment", height(160));
    avni.patch.mockRejectedValueOnce(answered(500));
    expect(await went(saves.submit("assessment", view("assessment")))).toBe(false);
    expect(await went(saves.submit("assessment", view("assessment")))).toBe(true);
    expect(await went(saves.discard("assessment"))).toBe(true);
    schedule.mockRejectedValueOnce(lostReply());
    expect(await went(saves.bookReview())).toBe(false);
    expect(await went(saves.bookReview())).toBe(true);
    for (const answer of [true, false]) expect(await went(saves.during(async () => answer))).toBe(answer);
  });

  // The page then says that the form is submitted, and what was typed since stays with the copy it is named by.
  it("did not fail when an earlier try turns out to have gone in", async () => {
    const avni = fakeAvni();
    const land = landing(avni);
    const { saves, type, view, reread } = open(avni);
    type("assessment", height(158));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    const submitting = saves.submit("assessment", view("assessment"));
    const errand = saves.errand();
    reread();
    land();
    expect(await submitting).toBeNull();
    expect(await errand).toBe(true);
  });
});

describe("a page that is left, or stops", () => {
  it("still settles its last save when another page takes the case over", async () => {
    const avni = fakeAvni();
    const { saves, copy, type } = open(avni);
    const land = landing(avni);
    type("assessment", height(158));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    type("assessment", weight(60));
    const stopped = saves.stop();
    land();
    await stopped;
    expect(copy("assessment")).toMatchObject({ answers: { ...height(158), ...weight(60) }, basedOn: versionOf(avni.held[0]) });
    expect(copy("assessment")).not.toHaveProperty("sent");
  });

  // 23 Dec 2026: it went out under the page opened after it, which then took it for another window's.
  it("sends no save that had not left when another page has taken the case over", async () => {
    const avni = fakeAvni([draftOf({ "PS Weight kg": 58 })]);
    const before = open(avni);
    before.type("assessment", weight(60));
    let answer = () => {};
    avni.visitsNow.mockImplementationOnce(async () => {
      await new Promise<void>((done) => (answer = done));
      return [avni.held[0]];
    });
    const sending = before.saves.flush(); // still looking at the form
    before.saves.forget(true);
    const after = open(avni, before.storage);
    answer();
    await sending;
    expect(avni.patch).not.toHaveBeenCalled();
    after.type("assessment", height(158));
    await after.saves.flush();
    expect(last(after.shown.states)).toBe("assessment:saved");
    expect(avni.held[0].observations).toMatchObject({ "PS Weight kg": 60, "PS Height cm": 158 });
  });

  it("writes nothing down any more once its user signs out", async () => {
    const avni = fakeAvni();
    const { saves, copy, type, storage } = open(avni);
    const land = landing(avni);
    type("assessment", height(158));
    void saves.flush(); // still reading the form
    saves.forget();
    storage.clear();
    await vi.advanceTimersByTimeAsync(0);
    land();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(copy("assessment")).toBeNull();
    expect(type("assessment", weight(60))).toEqual({ unsaved: true, kept: false });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(storage.length).toBe(0);
    expect([avni.create.mock.calls.length, avni.patch.mock.calls.length]).toEqual([1, 0]);
  });

  it("sends nothing more either, once its user signs out", async () => {
    const avni = fakeAvni();
    const { saves, type } = open(avni);
    type("assessment", height(158));
    saves.forget();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_RETRY_MS);
    expect(avni.create).not.toHaveBeenCalled();
  });

  it("does not put an older visit into a case that was read afresh meanwhile", async () => {
    const avni = fakeAvni();
    const { saves, shown, type } = open(avni);
    const land = landing(avni);
    type("assessment", height(158));
    void saves.flush();
    await vi.advanceTimersByTimeAsync(0);
    saves.closed();
    expect(saves.woman()).toBeNull();
    const fresh = womanWith({});
    saves.opened(fresh);
    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown.woman).toBe(fresh);
  });
});
