import { describe, expect, it } from "vitest";
import type { FieldValue } from "@/forms/engine/answers";
import { applyUpdate, uploadingNote, withFile, withNewRow, withoutFile, withoutRow, withRowChange } from "./fieldUpdate";

describe("file answers changed by uploads that finish at their own time", () => {
  it("keeps both files when two uploads finish before the form redraws", () => {
    // Both uploads started while the answer held one file; each finishes with only its own link.
    const finished = [withFile("b"), withFile("c")];
    const answer = finished.reduce<FieldValue | undefined>((a, update) => applyUpdate(a, update), ["a"]);
    expect(answer).toEqual(["a", "b", "c"]);
  });

  it("adds the first file to an empty answer", () => {
    expect(applyUpdate(undefined, withFile("a"))).toEqual(["a"]);
  });

  it("removes one file from the answer as it stands, and clears the answer with the last", () => {
    expect(applyUpdate(["a", "b"], withoutFile("a"))).toEqual(["b"]);
    expect(applyUpdate(["a"], withoutFile("a"))).toBeUndefined();
  });

  it("takes a plain value as the new answer", () => {
    expect(applyUpdate(["a"], "typed")).toBe("typed");
    expect(applyUpdate(["a"], undefined)).toBeUndefined();
  });
});

describe("uploadingNote", () => {
  it("says nothing when no file is uploading", () => {
    expect(uploadingNote(0)).toBeNull();
  });

  it("asks the user to wait, and says what leaving now would cost", () => {
    expect(uploadingNote(1)).toBe("1 file is still uploading. Save, or leave this step, once it has finished; otherwise it is not kept.");
    expect(uploadingNote(3)).toBe("3 files are still uploading. Save, or leave this step, once they have finished; otherwise they are not kept.");
  });
});

describe("withRowChange", () => {
  it("keeps both files that finish together in rows of one group, and the other cells as they stand", () => {
    const start = { g: [{ f: ["a"], note: "kept" }, { f: [] }], other: "x" };
    // Each change is worked out from the answers as they stand when it lands, not as they were drawn.
    const once = withRowChange(start, "g", 0, "f", withFile("b"));
    const twice = withRowChange(once, "g", 0, "f", withFile("c"));
    expect(twice).toEqual({ g: [{ f: ["a", "b", "c"], note: "kept" }, { f: [] }], other: "x" });
    expect(start.g[0].f).toEqual(["a"]); // nothing changed in place
  });
});

// A record is added to and taken out of the answers as the form keeps them, so the other records keep a field that is hidden in them.
describe("the records of a group", () => {
  const start = { g: [{ alive: "yes", hiddenAge: 62 }, { alive: "no", hiddenAge: 70 }], other: "x" };

  it("adds an empty one at the end, or as the first", () => {
    expect(withNewRow(start, "g")).toEqual({ ...start, g: [...start.g, {}] });
    expect(withNewRow({ other: "x" }, "g")).toEqual({ other: "x", g: [{}] });
  });

  it("takes out one and leaves the others whole", () => {
    expect(withoutRow(start, "g", 0)).toEqual({ ...start, g: [{ alive: "no", hiddenAge: 70 }] });
    expect(start.g).toHaveLength(2); // nothing changed in place
  });
});
