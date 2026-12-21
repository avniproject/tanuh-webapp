import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CachedEncounter } from "./encounters";
import type { EncounterWithLocation } from "./impl";
import {
  chooseGroup,
  groupOrderFor,
  heldByViewer,
  nextAndHeld,
  nextCaseIn,
  nextCaseButtonLabel,
  nextCaseLine,
  reviewsToday,
  takeNextCase,
  TURN_HINT,
  turnOrder,
  waitingCounts,
} from "./queueChoice";
import { queueRowKey, type QueueRow } from "./queueRows";
import type { TakeResult } from "./caseHold";
import { classify, signalsOf } from "./caseSignals";
import {
  IN_REVIEW_BY_CONCEPT,
  IN_REVIEW_SINCE_CONCEPT,
  OCSHR_RESULT_CONCEPT,
  QUEUE_GROUPS,
  RANDOM_SAMPLE_ID_CONCEPT,
  REVIEWED_ORAL_SCREENING_CONCEPT,
  type QueueGroup,
} from "@/constants/tanuhConcepts";

const NOW = new Date(2026, 9, 7, 10, 30);

// A clinician whose own order on `now`'s day starts with `group`, for tests whose expectation rests on the day's first group.
const viewerStartingWith = (group: QueueGroup, now: Date): string => {
  for (let i = 0; i < 100; i++) if (groupOrderFor(`clinician${i}`, now)[0] === group) return `clinician${i}`;
  throw new Error(`No clinician starts on ${group}`);
};
const at = (minute: number, day = 7) => new Date(2026, 9, day, 10, minute).toISOString();

const screening = (id: string, minute: number, flw: boolean, edge: "Suspicious" | null = null): CachedEncounter =>
  ({
    ID: id,
    "Subject ID": "p-" + id,
    Voided: false,
    "Encounter date time": at(minute),
    flwPositive: flw,
    edgeVerdict: edge,
    observations: { [OCSHR_RESULT_CONCEPT.name]: "Not High Risk" },
  }) as unknown as CachedEncounter;

const row = (id: string, minute: number, flw: boolean, held?: { by: string; modifiedMinute: number }): QueueRow => {
  const s = screening(id, minute, flw, flw ? null : "Suspicious");
  const cls = classify(signalsOf(s));
  if (!held) return { kind: "screening", screening: s, cls };
  const stored = {
    ID: "r-" + id,
    observations: { [IN_REVIEW_BY_CONCEPT.name]: held.by, [IN_REVIEW_SINCE_CONCEPT.name]: at(held.modifiedMinute) },
    audit: { "Last modified at": at(held.modifiedMinute) },
  } as unknown as CachedEncounter;
  return {
    kind: "booked",
    review: { encounterUuid: "r-" + id } as unknown as EncounterWithLocation,
    stored,
    screening: s,
    cls,
  };
};

describe("turnOrder (PE-410)", () => {
  it.each([
    ["FLW flag + AI flag", ["FLW flag", "AI flag", "Non-suspicious", "FLW flag + AI flag"]],
    ["FLW flag", ["AI flag", "Non-suspicious", "FLW flag + AI flag", "FLW flag"]],
    ["AI flag", ["Non-suspicious", "FLW flag + AI flag", "FLW flag", "AI flag"]],
    ["Non-suspicious", ["FLW flag + AI flag", "FLW flag", "AI flag", "Non-suspicious"]],
  ] as const)("after a %s review starts with the group after it", (last, order) => {
    expect(turnOrder(last, "dr.a", NOW)).toEqual(order);
  });
  it("is the clinician's own order of the day before their first review", () => {
    const viewer = viewerStartingWith("AI flag", NOW);
    expect(turnOrder(null, viewer, NOW)).toEqual(groupOrderFor(viewer, NOW));
    expect(turnOrder(null, viewer, NOW)[0]).toBe("AI flag");
  });
});

describe("chooseGroup", () => {
  const all = { "FLW flag + AI flag": 1, "FLW flag": 1, "AI flag": 1, "Non-suspicious": 1 };
  const none = { "FLW flag + AI flag": 0, "FLW flag": 0, "AI flag": 0, "Non-suspicious": 0 };
  it("takes the first group in turn with a case waiting", () =>
    expect(chooseGroup(all, turnOrder("FLW flag", "dr.a", NOW))).toBe("AI flag"));
  it("skips the next group when it is empty", () =>
    expect(chooseGroup({ ...all, "AI flag": 0 }, turnOrder("FLW flag", "dr.a", NOW))).toBe("Non-suspicious"));
  it("skips two empty groups in a row", () =>
    expect(chooseGroup({ ...all, "AI flag": 0, "Non-suspicious": 0 }, turnOrder("FLW flag", "dr.a", NOW))).toBe(
      "FLW flag + AI flag",
    ));
  it.each(QUEUE_GROUPS)("keeps taking the only group with cases, after a %s review", (last) =>
    expect(chooseGroup({ ...none, "AI flag": 3 }, turnOrder(last, "dr.a", NOW))).toBe("AI flag"));
  it("is null when nothing waits", () => expect(chooseGroup(none, QUEUE_GROUPS)).toBeNull());
});

// PE-304: the dry run saw every clinician start on FLW flag. Each clinician's first group of the day is now their own,
// and changes from day to day.
describe("groupOrderFor", () => {
  it("gives every group once, and the same order all day", () => {
    const morning = groupOrderFor("physician1", new Date(2026, 10, 27, 9, 0));
    expect([...morning].sort()).toEqual([...QUEUE_GROUPS].sort());
    expect(groupOrderFor("physician1", new Date(2026, 10, 27, 0, 0))).toEqual(morning);
    expect(groupOrderFor("physician1", new Date(2026, 10, 27, 23, 59))).toEqual(morning);
  });
  it("starts clinicians on different groups", () => {
    const day = new Date(2026, 10, 27, 9, 0);
    const firsts = new Set(Array.from({ length: 30 }, (_, i) => groupOrderFor(`clinician${i}`, day)[0]));
    expect(firsts.size).toBe(4);
  });
  it("moves a clinician's first group from day to day", () => {
    const firsts = new Set(Array.from({ length: 30 }, (_, d) => groupOrderFor("physician1", new Date(2026, 10, 1 + d, 9))[0]));
    expect(firsts.size).toBe(4);
  });
});

// FW13: "an" before a group that starts with a vowel.
describe("nextCaseLine", () => {
  it("names the next group with the right article", () => {
    expect(nextCaseLine("AI flag", false, false)).toBe("Next case will be an AI flag case.");
    expect(nextCaseLine("FLW flag", false, false)).toBe("Next case will be a FLW flag case.");
    expect(nextCaseLine("Non-suspicious", false, false)).toBe("Next case will be a Non-suspicious case.");
    expect(nextCaseLine("FLW flag + AI flag", false, false)).toBe("Next case will be a FLW flag + AI flag case.");
  });
  it("gives the turn hint from the groups' order", () => {
    expect(TURN_HINT).toBe(
      "Opens the oldest waiting case of the next group in turn: FLW flag + AI flag → FLW flag → AI flag → Non-suspicious.",
    );
  });
  it("says when nothing is waiting", () => {
    expect(nextCaseLine(null, false, false)).toBe("No cases pending review.");
  });
  it("says no other case waits when the clinician holds one", () => {
    expect(nextCaseLine(null, true, false)).toBe("No other cases pending review.");
  });
  it("has no line when the last press failed, since the failed cases are left out of the next group", () => {
    expect(nextCaseLine(null, false, true)).toBeNull();
    expect(nextCaseLine(null, true, true)).toBeNull();
  });
});

describe("nextCaseIn", () => {
  it("returns the oldest and skips one held live by another clinician", () => {
    const rows = [row("a", 5, true), row("b", 1, true, { by: "dr.b", modifiedMinute: 25 }), row("c", 3, true)];
    expect(nextCaseIn(rows, "FLW flag", "dr.a", NOW)?.screening?.ID).toBe("c");
  });
  it("takes a row whose hold is 11 minutes old", () => {
    const rows = [row("a", 5, true), row("b", 1, true, { by: "dr.b", modifiedMinute: 19 })];
    expect(nextCaseIn(rows, "FLW flag", "dr.a", NOW)?.screening?.ID).toBe("b");
  });
  it("is undefined when the group has none", () => {
    expect(nextCaseIn([row("a", 5, true)], "AI flag", "dr.a", NOW)).toBeUndefined();
  });
});

describe("heldByViewer", () => {
  it("finds the viewer's live hold and ignores others", () => {
    const rows = [row("a", 5, true, { by: "dr.b", modifiedMinute: 25 }), row("b", 2, false, { by: "dr.a", modifiedMinute: 25 })];
    expect(heldByViewer(rows, "dr.a", NOW)?.screening?.ID).toBe("b");
    expect(heldByViewer([row("a", 5, true)], "dr.a", NOW)).toBeUndefined();
  });
});

describe("waitingCounts", () => {
  it("leaves out pending and held rows", () => {
    const pending = row("p", 1, true);
    if (pending.cls) pending.cls = { ...pending.cls, ocshrPending: true };
    const rows = [row("a", 1, true), row("b", 2, false), row("c", 3, true, { by: "dr.b", modifiedMinute: 25 }), row("d", 4, true, { by: "dr.a", modifiedMinute: 25 }), pending];
    expect(waitingCounts(rows, "dr.a", NOW)).toEqual({ "FLW flag + AI flag": 0, "FLW flag": 1, "AI flag": 1, "Non-suspicious": 0, total: 2 });
  });
});

const review = (
  id: string,
  by: string,
  stamp: string | undefined,
  day = 7,
  voided = false,
  minute = 20,
): CachedEncounter =>
  ({
    ID: id,
    Voided: voided,
    "Encounter date time": at(minute, day),
    observations: { [IN_REVIEW_BY_CONCEPT.name]: by, ...(stamp ? { [REVIEWED_ORAL_SCREENING_CONCEPT.name]: stamp } : {}) },
  }) as unknown as CachedEncounter;

// A case the worker and the AI both flagged is its own group (PE-391).
const both = (id: string, minute: number): QueueRow => {
  const s = screening(id, minute, true, "Suspicious");
  return { kind: "screening", screening: s, cls: classify(signalsOf(s)) };
};

// Negative on every signal with a low Random Sample ID, so the case sits in Non-suspicious (caseSignals.ts classify).
const safety = (id: string, minute: number): QueueRow => {
  const s = {
    ...screening(id, minute, false, null),
    observations: { [OCSHR_RESULT_CONCEPT.name]: "Not High Risk", [RANDOM_SAMPLE_ID_CONCEPT.name]: 0.01 },
    edgeVerdict: "Non-Suspicious",
  } as unknown as CachedEncounter;
  return { kind: "screening", screening: s, cls: classify(signalsOf(s)) };
};

describe("reviewsToday: reviewed", () => {
  const screenings = [screening("s1", 1, true), screening("s2", 2, false, "Suspicious")];
  it("counts today's own reviews by group, not yesterday's, another clinician's or unstamped", () => {
    const reviews = [
      review("r1", "dr.a", "s1"),
      review("r2", "dr.a", "s2"),
      review("r3", "dr.a", "s2"),
      review("r4", "dr.a", "s1", 6),
      review("r5", "dr.b", "s1"),
      review("r6", "dr.a", undefined),
      review("r7", "dr.a", "nope"),
      review("r8", "dr.a", "s1", 7, true),
    ];
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).reviewed).toEqual({ "FLW flag + AI flag": 0, "FLW flag": 1, "AI flag": 2, "Non-suspicious": 0 });
  });
});

// PE-410: the group of the latest review the clinician completed today is where the turn goes on from.
describe("reviewsToday: last", () => {
  const sNone = {
    ...screening("sNone", 4, false, null),
    observations: {},
  } as unknown as CachedEncounter;
  const screenings = [
    screening("s1", 1, true),
    screening("s2", 2, false, "Suspicious"),
    screening("s3", 3, true, "Suspicious"),
    sNone,
  ];
  it("is the group of the latest of today's own reviews, whatever their order in the store", () => {
    const reviews = [review("r1", "dr.a", "s2", 7, false, 30), review("r2", "dr.a", "s1", 7, false, 10), review("r3", "dr.a", "s3", 7, false, 20)];
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).last).toBe("AI flag");
    expect(reviewsToday([...reviews].reverse(), screenings, "dr.a", NOW).last).toBe("AI flag");
  });
  it("leaves out yesterday's, another clinician's, deleted and unstamped reviews", () => {
    const reviews = [
      review("r1", "dr.a", "s1", 7, false, 10),
      review("r2", "dr.a", "s2", 6, false, 50),
      review("r3", "dr.b", "s2", 7, false, 50),
      review("r4", "dr.a", "s2", 7, true, 50),
      review("r5", "dr.a", undefined, 7, false, 50),
    ];
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).last).toBe("FLW flag");
  });
  it("passes over a latest review whose screening is gone or in no group, to the one before", () => {
    const reviews = [
      review("r1", "dr.a", "nope", 7, false, 40),
      review("r2", "dr.a", "sNone", 7, false, 35),
      review("r3", "dr.a", "s2", 7, false, 30),
    ];
    expect(classify(signalsOf(sNone)).group).toBeFalsy();
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).last).toBe("AI flag");
  });
  it("moves only on a completed review, not on one still held or one released", () => {
    const stamped = (id: string, by: string, stamp: string, minute: number, extra: object) =>
      ({
        ID: id,
        Voided: false,
        observations: {
          [IN_REVIEW_BY_CONCEPT.name]: by,
          [REVIEWED_ORAL_SCREENING_CONCEPT.name]: stamp,
          [IN_REVIEW_SINCE_CONCEPT.name]: at(minute),
        },
        ...extra,
      }) as unknown as CachedEncounter;
    const reviews = [
      review("r1", "dr.a", "s1", 7, false, 10),
      stamped("r2", "dr.a", "s2", 30, {}),
      stamped("r3", "dr.a", "s3", 40, {}),
    ];
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).last).toBe("FLW flag");
  });
  it("is null before the clinician's first review today", () => {
    expect(reviewsToday([review("r1", "dr.a", "s1", 6)], screenings, "dr.a", NOW).last).toBeNull();
  });
  it("breaks a tie on the same time by review id, whatever the store order", () => {
    const reviews = [review("r1", "dr.a", "s1", 7, false, 20), review("r2", "dr.a", "s2", 7, false, 20)];
    expect(reviewsToday(reviews, screenings, "dr.a", NOW).last).toBe("AI flag");
    expect(reviewsToday([...reviews].reverse(), screenings, "dr.a", NOW).last).toBe("AI flag");
  });
});

// The button's choice (PE-249, PE-410): the oldest waiting case of the next group in turn after the clinician's last
// review today; a refused case moves to the next one in that group, then to the next group in turn.
describe("takeNextCase", () => {
  const key = (r: QueueRow) => r.screening?.ID;
  // Tests whose expectation rests on the day's first group being FLW flag, before any review.
  const flwFirst = viewerStartingWith("FLW flag", NOW);

  it("gives a clinician who starts on AI flag an AI case, as the panel says", async () => {
    const viewer = viewerStartingWith("AI flag", NOW);
    const rows = [row("f1", 1, true), row("a1", 2, false)];
    const take = vi.fn(async (r: QueueRow) => ({ reviewUuid: "rev-" + key(r) }));
    expect(nextAndHeld(rows, null, new Set(), viewer, NOW).next).toBe("AI flag");
    await expect(takeNextCase(rows, null, viewer, NOW, take)).resolves.toBe("rev-a1");
  });

  it("takes the oldest waiting case of the next group in turn", async () => {
    const rows = [row("f1", 3, true), row("a2", 5, false), row("a1", 2, false)];
    const take = vi.fn(async (r: QueueRow) => ({ reviewUuid: "rev-" + key(r) }));
    await expect(takeNextCase(rows, "FLW flag", "dr.a", NOW, take)).resolves.toBe("rev-a1");
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("tries the next case in the same group when one is refused", async () => {
    const rows = [row("a1", 2, false), row("a2", 5, false), row("f1", 1, true)];
    const take = vi.fn(async (r: QueueRow) =>
      key(r) === "a1" ? { refused: "held" as const } : { reviewUuid: "rev-" + key(r) },
    );
    await expect(takeNextCase(rows, "FLW flag", "dr.a", NOW, take)).resolves.toBe("rev-a2");
    expect(take.mock.calls.map(([r]) => key(r))).toEqual(["a1", "a2"]);
  });

  it("chooses again among the other groups once a group's cases are all refused", async () => {
    const rows = [row("a1", 2, false), row("f1", 1, true), row("f2", 4, true)];
    const take = vi.fn(async (r: QueueRow) =>
      key(r) === "a1" || key(r) === "f1" ? { refused: "completed" as const } : { reviewUuid: "rev-" + key(r) },
    );
    await expect(takeNextCase(rows, "FLW flag", "dr.a", NOW, take)).resolves.toBe("rev-f2");
    expect(take.mock.calls.map(([r]) => key(r))).toEqual(["a1", "f1", "f2"]);
  });

  it("gives up after every waiting case is refused, and never tries one held by someone else", async () => {
    const rows = [row("a1", 2, false), row("f1", 1, true), row("f2", 4, true, { by: "dr.b", modifiedMinute: 25 })];
    const take = vi.fn<(r: QueueRow) => Promise<TakeResult>>(async () => ({ refused: "gone" }));
    await expect(takeNextCase(rows, null, flwFirst, NOW, take)).resolves.toBeNull();
    expect(take.mock.calls.map(([r]) => key(r))).toEqual(["f1", "a1"]);
  });

  it("tries nothing when nothing waits", async () => {
    const take = vi.fn();
    await expect(takeNextCase([], null, "dr.a", NOW, take)).resolves.toBeNull();
    expect(take).not.toHaveBeenCalled();
  });

  // FW1: one case that fails no longer stops every press on the same oldest case.
  describe("a case that fails", () => {
    let logged: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      logged = vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => logged.mockRestore());

    it("is logged and passed over, and the next case is taken", async () => {
      const rows = [row("f1", 1, true), row("f2", 2, true)];
      const take = vi.fn(async (r: QueueRow) => {
        if (key(r) === "f1") throw new Error("503");
        return { reviewUuid: "rev-" + key(r) };
      });
      await expect(takeNextCase(rows, null, "dr.a", NOW, take)).resolves.toBe("rev-f2");
      expect(take.mock.calls.map(([r]) => key(r))).toEqual(["f1", "f2"]);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged.mock.calls[0]).toContainEqual(new Error("503"));
    });

    it("moves on to the next group when every case of a group fails", async () => {
      const rows = [row("f1", 1, true), row("a1", 2, false)];
      const take = vi.fn(async (r: QueueRow): Promise<TakeResult> => {
        if (key(r) === "f1") throw new Error("503");
        return { reviewUuid: "rev-" + key(r) };
      });
      await expect(takeNextCase(rows, null, flwFirst, NOW, take)).resolves.toBe("rev-a1");
      expect(take.mock.calls.map(([r]) => key(r))).toEqual(["f1", "a1"]);
    });

    it("raises one error when nothing could be taken and a case failed", async () => {
      const rows = [row("f1", 1, true), row("f2", 2, true), row("a1", 3, false)];
      const take = vi.fn(async (r: QueueRow): Promise<TakeResult> => {
        if (key(r) === "a1") return { refused: "held" };
        throw new Error("503 " + key(r));
      });
      await expect(takeNextCase(rows, null, "dr.a", NOW, take)).rejects.toThrow();
      expect(take).toHaveBeenCalledTimes(3);
      expect(logged).toHaveBeenCalledTimes(2);
    });
  });

  it("records the cases it passed over, refused or failed, and not the one it took", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const held = row("m1", 0, true, { by: flwFirst, modifiedMinute: 25 });
    const rows = [held, row("f1", 1, true), row("f2", 2, true), row("a1", 3, false)];
    const take = vi.fn(async (r: QueueRow): Promise<TakeResult> => {
      if (key(r) === "f1") throw new Error("503");
      if (key(r) === "a1") return { reviewUuid: "rev-a1" };
      return { refused: "reviewed" };
    });
    const passedOver = new Set<string>();
    await expect(takeNextCase(rows, null, flwFirst, NOW, take, held, passedOver)).resolves.toBe("rev-a1");
    expect([...passedOver].sort()).toEqual(["f1", "f2", "r-m1"]);
    logged.mockRestore();
  });

  // FW12: Continue case renews the hold before the page opens, so the clinician keeps the case for ten more minutes.
  describe("continuing the case the clinician holds", () => {
    const mine = () => row("m1", 0, true, { by: "dr.a", modifiedMinute: 25 });

    it("takes the held case again, and gives it, before any waiting case", async () => {
      const held = mine();
      const take = vi.fn(async (r: QueueRow) => ({ reviewUuid: "rev-" + key(r) }));
      await expect(takeNextCase([held, row("f1", 1, true)], null, "dr.a", NOW, take, held)).resolves.toBe("rev-m1");
      expect(take.mock.calls.map(([r]) => key(r))).toEqual(["m1"]);
    });

    it("moves on to the next waiting case when the held case cannot be taken again", async () => {
      const held = mine();
      const take = vi.fn(async (r: QueueRow): Promise<TakeResult> =>
        key(r) === "m1" ? { refused: "completed" } : { reviewUuid: "rev-" + key(r) },
      );
      await expect(takeNextCase([held, row("f1", 1, true)], null, "dr.a", NOW, take, held)).resolves.toBe("rev-f1");
      expect(take.mock.calls.map(([r]) => key(r))).toEqual(["m1", "f1"]);
    });

    it("moves on, and logs, when renewing the held case fails", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      const held = mine();
      const take = vi.fn(async (r: QueueRow): Promise<TakeResult> => {
        if (key(r) === "m1") throw new Error("503");
        return { reviewUuid: "rev-" + key(r) };
      });
      await expect(takeNextCase([held, row("f1", 1, true)], null, "dr.a", NOW, take, held)).resolves.toBe("rev-f1");
      expect(logged).toHaveBeenCalledTimes(1);
      logged.mockRestore();
    });
  });
});

describe("nextCaseButtonLabel", () => {
  it("reads Start review when the clinician holds no case", () => {
    expect(nextCaseButtonLabel(null)).toBe("Start review");
  });
  it("reads Continue case with the held case's id", () => {
    expect(nextCaseButtonLabel({ caseId: "P1" })).toBe("Continue case P1");
  });
  it("reads Continue case alone when the held case has no id", () => {
    expect(nextCaseButtonLabel({ caseId: null })).toBe("Continue case");
  });
});

// After a press, the cases it passed over are left out of the next-case line and Continue case until the next press
// reads the queue again: a light refresh still lists them, and a press would only be refused on them again.
describe("nextAndHeld", () => {
  const viewer = viewerStartingWith("FLW flag", NOW);
  const held = row("m1", 0, true, { by: viewer, modifiedMinute: 25 });
  const rows = [held, row("f1", 1, true), row("a1", 2, false)];

  it("is the queue's own next group and held case when no case was passed over", () => {
    const shown = nextAndHeld(rows, null, new Set(), viewer, NOW);
    expect(shown.next).toBe(chooseGroup(waitingCounts(rows, viewer, NOW), turnOrder(null, viewer, NOW)));
    expect(shown.next).toBe("FLW flag");
    expect(shown.held && queueRowKey(shown.held)).toBe("r-m1");
  });

  it("leaves out the cases the last press passed over", () => {
    expect(nextAndHeld(rows, null, new Set(["f1", "r-m1"]), viewer, NOW)).toEqual({ next: "AI flag", held: undefined });
    expect(nextAndHeld(rows, null, new Set(["f1", "a1"]), viewer, NOW).next).toBeNull();
  });
});

// PE-391: a case the worker and the AI both flagged is its own group, with its own count and its own turn.
describe("the FLW flag + AI flag group", () => {
  const none = { "FLW flag + AI flag": 0, "FLW flag": 0, "AI flag": 0, "Non-suspicious": 0 };
  it("is counted on its own, not as FLW flag", () => {
    const rows = [both("b1", 1), both("b2", 2), row("f1", 3, true), row("a1", 4, false)];
    expect(waitingCounts(rows, "dr.a", NOW)).toEqual({ "FLW flag + AI flag": 2, "FLW flag": 1, "AI flag": 1, "Non-suspicious": 0, total: 4 });
  });

  it("comes after a Non-suspicious review", async () => {
    // A clinician whose own day order starts on AI flag, so only the last review puts FLW flag + AI flag first.
    const viewer = viewerStartingWith("AI flag", NOW);
    const rows = [row("f1", 1, true), row("a1", 2, false), both("b1", 3), safety("n1", 4)];
    const take = vi.fn(async (r: QueueRow) => ({ reviewUuid: "rev-" + r.screening?.ID }));
    expect(nextAndHeld(rows, "Non-suspicious", new Set(), viewer, NOW).next).toBe("FLW flag + AI flag");
    await expect(takeNextCase(rows, "Non-suspicious", viewer, NOW, take)).resolves.toBe("rev-b1");
  });

  it("is followed by FLW flag", async () => {
    const rows = [both("b1", 1), row("f1", 2, true)];
    const take = vi.fn(async (r: QueueRow) => ({ reviewUuid: "rev-" + r.screening?.ID }));
    await expect(takeNextCase(rows, "FLW flag + AI flag", "dr.a", NOW, take)).resolves.toBe("rev-f1");
  });

  it("takes the oldest case of the group", () => {
    expect(nextCaseIn([both("b2", 5), both("b1", 2), row("f1", 1, true)], "FLW flag + AI flag", "dr.a", NOW)?.screening?.ID).toBe("b1");
  });

  it("counts a review of a both-flagged screening under it", () => {
    const review = {
      ID: "r1",
      Voided: false,
      "Encounter date time": at(20),
      observations: { [IN_REVIEW_BY_CONCEPT.name]: "dr.a", [REVIEWED_ORAL_SCREENING_CONCEPT.name]: "s1" },
    } as unknown as CachedEncounter;
    expect(reviewsToday([review], [screening("s1", 1, true, "Suspicious")], "dr.a", NOW).reviewed).toEqual({ ...none, "FLW flag + AI flag": 1 });
    expect(reviewsToday([review], [screening("s1", 1, true, "Suspicious")], "dr.a", NOW).last).toBe("FLW flag + AI flag");
  });

  it("starts some clinicians' day on it", () => {
    const day = new Date(2026, 10, 27, 9, 0);
    expect(Array.from({ length: 30 }, (_, i) => groupOrderFor(`clinician${i}`, day)[0])).toContain("FLW flag + AI flag");
  });
});

// PE-410: a run of presses, each taken case completed before the next press.
describe("a run of reviews", () => {
  // Each press takes a case from `rows` as the review page's Complete and review next case would, with the last group
  // read from the reviews so far; the taken row leaves the queue and its review is completed a minute later.
  const run = async (viewer: string, rows: QueueRow[], reviews: CachedEncounter[], presses: number): Promise<QueueGroup[]> => {
    const taken: QueueGroup[] = [];
    for (let i = 0; i < presses; i++) {
      let took: QueueRow | undefined;
      await takeNextCase(rows, reviewsToday(reviews, allScreenings, viewer, NOW).last, viewer, NOW, async (r) => {
        took = r;
        return { reviewUuid: "rev-" + r.screening?.ID };
      });
      if (!took?.screening || !took.cls?.group) throw new Error("press took nothing");
      taken.push(took.cls.group);
      allScreenings.push(took.screening);
      rows.splice(rows.indexOf(took), 1);
      reviews.push(review("r-" + took.screening.ID, viewer, took.screening.ID, 7, false, 30 + reviews.length));
    }
    return taken;
  };
  let allScreenings: CachedEncounter[];
  beforeEach(() => {
    allScreenings = [];
  });

  it("follows the fixed turn with no group twice in a row when every group has cases", async () => {
    const viewer = viewerStartingWith("FLW flag + AI flag", NOW);
    const rows = [1, 2, 3].flatMap((i) => [
      both(`b${i}`, i),
      row(`f${i}`, i, true),
      row(`a${i}`, i, false),
      safety(`n${i}`, i),
    ]);
    const taken = await run(viewer, rows, [], 12);
    expect(taken).toEqual([...QUEUE_GROUPS, ...QUEUE_GROUPS, ...QUEUE_GROUPS]);
  });

  it("gives no run of one group when a group that was empty fills up", async () => {
    const viewer = viewerStartingWith("FLW flag + AI flag", NOW);
    const rows = [1, 2, 3, 4].flatMap((i) => [both(`b${i}`, i), row(`a${i}`, i, false), safety(`n${i}`, i)]);
    const reviews: CachedEncounter[] = [];
    const first = await run(viewer, rows, reviews, 6);
    expect(first).toEqual(["FLW flag + AI flag", "AI flag", "Non-suspicious", "FLW flag + AI flag", "AI flag", "Non-suspicious"]);
    rows.push(row("f1", 10, true), row("f2", 11, true), row("f3", 12, true));
    const more = await run(viewer, rows, reviews, 4);
    expect(more).toEqual(["FLW flag + AI flag", "FLW flag", "AI flag", "Non-suspicious"]);
    [...first, ...more].forEach((g, i, all) => i > 0 && expect(g).not.toBe(all[i - 1]));
  });
});
