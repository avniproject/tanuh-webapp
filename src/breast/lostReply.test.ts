import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { asSaved, sameObservations } from "./lostReply";

const visit = (observations: Record<string, unknown>) => ({ ID: "v", observations }) as unknown as EncounterApiResponse;

describe("what Avni holds once a save is in", () => {
  it("is what it had, with what the save said written over it", () => {
    expect(asSaved(visit({ A: 1, B: "old", C: "stays" }), { A: null, B: "new", D: ["x"] })).toEqual({ B: "new", C: "stays", D: ["x"] });
    expect(asSaved(null, { A: 1, B: null })).toEqual({ A: 1 });
  });
});

describe("sameObservations", () => {
  it("is false when an answer differs, is missing or is one too many", () => {
    expect(sameObservations({ A: 1, B: "x" }, { A: 1, B: "x" })).toBe(true);
    expect(sameObservations({ A: 1, B: "y" }, { A: 1, B: "x" })).toBe(false);
    expect(sameObservations({ A: 1 }, { A: 1, B: "x" })).toBe(false);
    expect(sameObservations({ A: 1, B: "x", C: 2 }, { A: 1, B: "x" })).toBe(false);
    expect(sameObservations({ A: ["x", "y"] }, { A: ["y", "x"] })).toBe(false);
  });

  it("takes a hospital's name for the uuid that was sent: Avni answers with nothing else", () => {
    expect(sameObservations({ "PS Institution": { Hospital: "Devanahalli MC", Taluk: "Devanahalli" } }, { "PS Institution": "c1d2-uuid" })).toBe(true);
  });

  it("does not mind the order of a record's fields, a field without an answer, or one file as a list", () => {
    const sent = { Records: [{ Relative: "Mother", Status: "Alive" }, { Relative: "Aunt" }], File: ["https://x/a.dcm"] };
    const held = { Records: [{ Status: "Alive", Relative: "Mother" }, { Relative: "Aunt", Status: null }], File: "https://x/a.dcm" };
    expect(sameObservations(held, sent)).toBe(true);
    expect(sameObservations({ ...held, Records: [{ Relative: "Mother", Status: "Dead" }, { Relative: "Aunt" }] }, sent)).toBe(false);
  });
});
