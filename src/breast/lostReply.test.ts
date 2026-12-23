import { describe, expect, it } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { CASE_OBS } from "./breastConcepts";
import { asSaved, sameObservations, stillHolds } from "./lostReply";

const visit = (observations: Record<string, unknown>) => ({ ID: "v", observations }) as unknown as EncounterApiResponse;

const nowhere = new Map<string, string>();

describe("what Avni holds once a save is in", () => {
  it("is what it had, with what the save said written over it", () => {
    expect(asSaved(visit({ A: 1, B: "old", C: "stays" }), { A: null, B: "new", D: ["x"] }, nowhere)).toEqual({ B: "new", C: "stays", D: ["x"] });
    expect(asSaved(null, { A: 1, B: null }, nowhere)).toEqual({ A: 1 });
  });

  it("names a hospital, which is sent as its uuid", () => {
    const places = new Map([["c1d2-uuid", "Devanahalli MC"]]);
    expect(asSaved(null, { "PS Institution": "c1d2-uuid", Notes: "c1d2" }, places)).toEqual({ "PS Institution": "Devanahalli MC", Notes: "c1d2" });
  });
});

describe("whether Avni still holds what a save said, a moment after it answered", () => {
  const said = { A: 1, B: null, C: "seen today" };
  const answer = { A: 1, C: "Seen today", Z: 9 };

  it("goes by the questions the save named, in the words they were sent in or in those of Avni's answer", () => {
    for (const C of ["seen today", "Seen today"]) expect(stillHolds({ A: 1, C, D: "a colleague's" }, said, answer)).toBe(true);
  });

  it("is over when one of them has another answer, has none, or has one again that was taken off", () => {
    for (const now of [{ A: 2, C: "Seen today" }, { C: "Seen today" }, { A: 1, B: "back", C: "Seen today" }]) expect(stillHolds(now, said, answer)).toBe(false);
  });

  it("knows one hospital from another, which was sent as a uuid", () => {
    const hospital = (name: string) => ({ "PS Institution": { Hospital: name, Taluk: "Devanahalli" } });
    const sent = { "PS Institution": "c1d2-uuid" };
    expect(stillHolds(hospital("Devanahalli MC"), sent, hospital("Devanahalli MC"))).toBe(true);
    expect(stillHolds(hospital("Vijayapura GH"), sent, hospital("Devanahalli MC"))).toBe(false);
  });

  it("leaves out the case's status, which the app writes on the review by itself", () => {
    expect(stillHolds({ [CASE_OBS.status]: "Completed" }, { [CASE_OBS.status]: "Open" }, { [CASE_OBS.status]: "Open" })).toBe(true);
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

  it("knows a hospital by its name, which Avni gives back first: the places it lies in come after it", () => {
    const held = { "PS Institution": { Hospital: "Devanahalli MC", Taluk: "Devanahalli" } };
    expect(sameObservations(held, { "PS Institution": "Devanahalli MC" })).toBe(true);
    for (const other of ["Vijayapura GH", "Devanahalli"]) expect(sameObservations(held, { "PS Institution": other })).toBe(false);
  });

  it("does not mind the order of a record's fields, a field without an answer, or one file as a list", () => {
    const sent = { Records: [{ Relative: "Mother", Status: "Alive" }, { Relative: "Aunt" }], File: ["https://x/a.dcm"] };
    const held = { Records: [{ Status: "Alive", Relative: "Mother" }, { Relative: "Aunt", Status: null }], File: "https://x/a.dcm" };
    expect(sameObservations(held, sent)).toBe(true);
    expect(sameObservations({ ...held, Records: [{ Relative: "Mother", Status: "Dead" }, { Relative: "Aunt" }] }, sent)).toBe(false);
  });
});
