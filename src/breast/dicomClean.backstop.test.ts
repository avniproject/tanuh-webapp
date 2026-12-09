import { describe, expect, it, vi } from "vitest";

// The cleaner's last guard: whatever the reader reports, a change that would touch the image refuses
// the file and changes nothing. The reader is replaced here because it no longer reports such a field.
vi.mock("./dicomParse", async (original) => {
  const real = await original<typeof import("./dicomParse")>();
  return {
    ...real,
    walkDicom: (_bytes: Uint8Array, visit: (el: import("./dicomParse").DicomElement) => void) => {
      visit({ tag: 0x00100010, start: 200, length: 10, vr: "PN", depth: 0, within: [] });
      return { syntax: real.EXPLICIT_LITTLE_ENDIAN, pixelStart: 205, pixelLength: 100, pixelEnd: 305, unreadTail: null };
    },
  };
});
const { cleanDicom, DicomRefused } = await import("./dicomClean");

describe("cleanDicom's last guard", () => {
  it("refuses a file when a field to blank overlaps the image", () => {
    const file = Uint8Array.from({ length: 400 }, (_, i) => i % 251);
    expect(() => cleanDicom(file)).toThrow(DicomRefused);
  });
});
