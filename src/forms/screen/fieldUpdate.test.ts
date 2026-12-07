import { describe, expect, it } from "vitest";
import type { FieldValue } from "@/forms/engine/answers";
import { applyUpdate, uploadingNote, withFile, withoutFile } from "./fieldUpdate";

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
