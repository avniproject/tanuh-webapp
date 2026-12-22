import { describe, expect, it } from "vitest";
import { DEFAULT_LIST_STATE, breastListKey, clearListStates, loadListState, saveListState } from "./listState";

function fakeStorage() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

describe("list state", () => {
  it("keeps each tab's choices for the signed-in scope", () => {
    const s = fakeStorage();
    saveListState(s, "1071:u1", "pending", { ...DEFAULT_LIST_STATE, sort: "opinion", group: "safety-sample", search: "P01" });
    expect(loadListState(s, "1071:u1", "pending")).toMatchObject({ sort: "opinion", group: "safety-sample", search: "P01" });
    expect(loadListState(s, "1071:u1", "completed")).toEqual(DEFAULT_LIST_STATE);
    expect(loadListState(s, "1113:u2", "pending")).toEqual(DEFAULT_LIST_STATE);
  });
  it("is back to the default after sign-out", () => {
    const s = fakeStorage();
    saveListState(s, "1071:u1", "pending", { ...DEFAULT_LIST_STATE, sort: "date" });
    clearListStates(s);
    expect(loadListState(s, "1071:u1", "pending")).toEqual(DEFAULT_LIST_STATE);
  });
  // 22 Dec 2026: a search left in the breast list's box came back after signing out and in, and hid the case looked for.
  it("clears the breast list's tab, tile, search and hospital at sign-out too, and nothing else", () => {
    const s = fakeStorage();
    s.setItem(breastListKey(1071, "u1"), JSON.stringify({ search: "p291" }));
    s.setItem("something-else", "kept");
    clearListStates(s);
    expect(s.getItem(breastListKey(1071, "u1"))).toBeNull();
    expect(s.getItem("something-else")).toBe("kept");
  });
  it("ignores a damaged entry", () => {
    const s = fakeStorage();
    s.setItem("list-state:1071:u1", "{not json");
    expect(loadListState(s, "1071:u1", "pending")).toEqual(DEFAULT_LIST_STATE);
  });
  it("falls back to all for a queue group that is not one of the five, and for an old state without one", () => {
    const s = fakeStorage();
    s.setItem("list-state:1071:u1", JSON.stringify({ pending: { queueGroup: "high-risk", sort: "date" } }));
    expect(loadListState(s, "1071:u1", "pending")).toMatchObject({ queueGroup: "all", sort: "date" });
    s.setItem("list-state:1071:u1", JSON.stringify({ pending: { sort: "date" } }));
    expect(loadListState(s, "1071:u1", "pending").queueGroup).toBe("all");
    s.setItem("list-state:1071:u1", JSON.stringify({ pending: { queueGroup: "ai" } }));
    expect(loadListState(s, "1071:u1", "pending").queueGroup).toBe("ai");
  });
  it("keeps the Completed tab's conclusion filter, and reads a damaged one as all (PE-391)", () => {
    const s = fakeStorage();
    s.setItem("list-state:1071:u1", JSON.stringify({ completed: { conclusion: "Erythroplakia" } }));
    expect(loadListState(s, "1071:u1", "completed").conclusion).toBe("Erythroplakia");
    for (const bad of [42, "", null, ["x"]]) {
      s.setItem("list-state:1071:u1", JSON.stringify({ completed: { conclusion: bad } }));
      expect(loadListState(s, "1071:u1", "completed").conclusion).toBeNull();
    }
    s.setItem("list-state:1071:u1", JSON.stringify({ completed: { riskOnly: true } }));
    expect(loadListState(s, "1071:u1", "completed").conclusion).toBeNull();
  });
  it("keeps the FLW flag + AI flag filter (PE-391)", () => {
    const s = fakeStorage();
    s.setItem("list-state:1071:u1", JSON.stringify({ pending: { queueGroup: "both" } }));
    expect(loadListState(s, "1071:u1", "pending").queueGroup).toBe("both");
  });
});
