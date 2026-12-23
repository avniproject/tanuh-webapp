import { describe, expect, it } from "vitest";
import type { Answers } from "@/forms/engine/answers";
import { given, made, womanWith } from "./__fixtures__/womanCase";
import { memoryStorage } from "./__fixtures__/memoryStorage";
import { loadAside } from "./asideStore";
import { takeUpCopies } from "./copies";
import { loadDraft, markSent, saveDraft, type DraftScope } from "./drafts";
import { versionOf } from "./version";
import { openedView } from "./womanCase";

const me: DraftScope = { orgId: 1071, userUuid: "dr-a" };
const height = (cm: number) => given("assessment", "PS Height cm", cm);
const assessment = (cm: number, modified = "2026-12-02T05:00:00.000Z") => made("assessment", "a", "2026-12-02T05:00:00.000Z", { "PS Height cm": cm }, modified);

describe("the copies of a case kept in this browser, when the case is opened", () => {
  const open = (saved: ReturnType<typeof assessment> | undefined, keep: (s: Storage) => void) => {
    const s = memoryStorage();
    keep(s);
    const woman = womanWith({}, saved ? { assessment: saved } : {});
    const { unsure, asides } = takeUpCopies(s, me, woman);
    expect(asides.assessment ?? null).toEqual(loadAside(s, me, "s", "assessment"));
    return { copy: loadDraft(s, me, "s", "assessment"), aside: loadAside(s, me, "s", "assessment"), unsure, again: () => takeUpCopies(s, me, woman).asides };
  };
  const about = { caseId: "P7BCS001", update: true, changed: Object.keys(height(160)) };
  const V0 = versionOf(assessment(158));
  const answers = (more: Answers) => ({ ...openedView(womanWith({}, { assessment: assessment(158) }), "assessment").kept, ...more });

  it("stay while they hold something Avni does not have", () => {
    const { copy, aside, unsure } = open(assessment(158), (s) => saveDraft(s, me, "s", "assessment", answers(height(160)), V0));
    expect(copy).toMatchObject({ answers: answers(height(160)), basedOn: V0 });
    expect([aside, unsure]).toEqual([null, {}]);
  });

  // SF004: they used to go without a word, though the next change to the form would have been typed over them.
  it("are set aside when somebody has saved the form since they were begun, and wait there", () => {
    const { copy, aside, again } = open(assessment(170, "2026-12-03T05:00:00.000Z"), (s) => saveDraft(s, me, "s", "assessment", answers(height(160)), V0, about));
    expect(copy).toBeNull();
    expect(aside).toMatchObject({ answers: height(160), caseId: "P7BCS001" });
    expect(again()).toEqual({ assessment: aside });
  });

  it("are set aside as well when the form they were begun on is gone: all of them then, since nothing else has them", () => {
    const weight = given("assessment", "PS Weight kg", 60); // saved before the last change, and gone with the form
    const { aside } = open(undefined, (s) => saveDraft(s, me, "s", "assessment", { ...height(160), ...weight }, V0, about));
    expect(aside).toMatchObject({ answers: { ...height(160), ...weight }, by: null });
  });

  it("go when Avni turns out to hold all of it: the save whose answer was lost had gone in", () => {
    const { copy, unsure } = open(assessment(160, "2026-12-03T05:00:00.000Z"), (s) => {
      saveDraft(s, me, "s", "assessment", answers(height(160)), V0);
      markSent(s, me, "s", "assessment", V0, { answers: answers(height(160)), observations: { "PS Height cm": 160 } });
    });
    expect(copy).toBeNull();
    expect(unsure).toEqual({});
  });

  it("go on from that save when more was typed after it", () => {
    const saved = assessment(160, "2026-12-03T05:00:00.000Z");
    const { copy } = open(saved, (s) => {
      saveDraft(s, me, "s", "assessment", answers(height(160)), V0);
      markSent(s, me, "s", "assessment", V0, { answers: answers(height(160)), observations: { "PS Height cm": 160 } });
      saveDraft(s, me, "s", "assessment", answers(height(161)), V0);
    });
    expect(copy).toMatchObject({ answers: answers(height(161)), basedOn: versionOf(saved), visit: "a" });
  });

  it("say what was sent without an answer while Avni does not hold it: it may get there yet", () => {
    const sent = { answers: answers(height(160)), observations: { "PS Height cm": 160 } };
    const { copy, unsure } = open(assessment(158), (s) => markSent(s, me, "s", "assessment", V0, sent));
    expect(copy).toMatchObject({ sent });
    expect(unsure).toEqual({ assessment: sent });
  });
});
