import { describe, expect, it } from "vitest";
import { DicomRefused, cleanDicom } from "./dicomClean";

// A small DICOM file built by hand: the 128-byte lead-in, "DICM", the preface, then the header
// fields and a picture. `explicit` picks which of the two header formats the fields are written in.
type Field = { tag: [number, number]; vr: string; value: string | Uint8Array | Field[][] | "undefined-sequence"; items?: Field[][] };
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u16 = (n: number) => Uint8Array.of(n & 255, n >> 8);
const u32 = (n: number) => Uint8Array.of(n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255);
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const even = (b: Uint8Array) => (b.length % 2 ? join(b, ascii(" ")) : b);
const LONG = new Set(["OB", "OW", "SQ", "UN", "UT"]);
function field(f: Field, explicit: boolean): Uint8Array {
  const tag = join(u16(f.tag[0]), u16(f.tag[1]));
  if (f.vr === "SQ") {
    // An open-ended sub-record: each item and the whole are closed by their own end markers.
    const body = join(
      ...(f.items ?? []).map((item) =>
        join(u16(0xfffe), u16(0xe000), u32(0xffffffff), ...item.map((x) => field(x, explicit)), u16(0xfffe), u16(0xe00d), u32(0)),
      ),
      u16(0xfffe),
      u16(0xe0dd),
      u32(0),
    );
    return explicit ? join(tag, ascii("SQ"), u16(0), u32(0xffffffff), body) : join(tag, u32(0xffffffff), body);
  }
  const value = even(typeof f.value === "string" ? ascii(f.value) : (f.value as Uint8Array));
  if (!explicit) return join(tag, u32(value.length), value);
  return LONG.has(f.vr) ? join(tag, ascii(f.vr), u16(0), u32(value.length), value) : join(tag, ascii(f.vr), u16(value.length), value);
}
const PICTURE = Uint8Array.from({ length: 64 }, (_, i) => (i * 7) % 256);
function dicom(fields: Field[], explicit: boolean, syntax = explicit ? "1.2.840.10008.1.2.1" : "1.2.840.10008.1.2"): Uint8Array {
  const preface = field({ tag: [0x0002, 0x0010], vr: "UI", value: syntax }, true);
  const body = join(...fields.map((f) => field(f, explicit)), field({ tag: [0x7fe0, 0x0010], vr: "OW", value: PICTURE }, explicit));
  return join(new Uint8Array(128), ascii("DICM"), preface, body);
}
const NAME = "SHARMA^LAKSHMI^DEVI^^";
const fields = (): Field[] => [
  { tag: [0x0008, 0x0060], vr: "CS", value: "CR" },
  { tag: [0x0008, 0x0080], vr: "LO", value: "City General Hospital" },
  { tag: [0x0008, 0x1070], vr: "PN", value: "RAO^TECH" },
  { tag: [0x0010, 0x0010], vr: "PN", value: NAME },
  { tag: [0x0010, 0x0020], vr: "LO", value: "MRN123456" },
  { tag: [0x0010, 0x0040], vr: "CS", value: "F" },
  { tag: [0x0028, 0x0010], vr: "US", value: u16(8) },
];
const has = (bytes: Uint8Array, needle: string) => new TextDecoder("latin1").decode(bytes).includes(needle);

describe("cleanDicom", () => {
  for (const explicit of [false, true]) {
    const format = explicit ? "explicit" : "implicit";

    it(`blanks who she is, where and by whom, in the ${format} format, and says what it removed`, () => {
      const file = dicom(fields(), explicit);
      const { bytes, removed } = cleanDicom(file);
      for (const secret of [NAME, "LAKSHMI", "MRN123456", "City General Hospital", "RAO^TECH"]) expect(has(bytes, secret)).toBe(false);
      expect(removed.sort()).toEqual(["hospital name", "operator", "patient ID", "patient name"]);
    });

    it(`leaves the picture, the file's length and everything else as they were (${format})`, () => {
      const file = dicom(fields(), explicit);
      const { bytes } = cleanDicom(file);
      expect(bytes.length).toBe(file.length);
      expect([...bytes.subarray(bytes.length - PICTURE.length)]).toEqual([...PICTURE]);
      expect(has(bytes, "CR")).toBe(true);
      expect(has(file, NAME)).toBe(true); // the bytes handed in are not changed
    });

    it(`reaches a name inside an open-ended sub-record (${format})`, () => {
      const nested: Field = { tag: [0x0040, 0x0275], vr: "SQ", value: "undefined-sequence", items: [[{ tag: [0x0010, 0x0010], vr: "PN", value: NAME }]] };
      const { bytes, removed } = cleanDicom(dicom([fields()[0], nested], explicit));
      expect(has(bytes, "LAKSHMI")).toBe(false);
      expect(removed).toEqual(["patient name"]);
    });
  }

  it("reports nothing removed for a file that was already clean", () => {
    const clean = fields().filter((f) => ![0x0080, 0x1070].includes(f.tag[1]) && f.tag[0] !== 0x0010);
    expect(cleanDicom(dicom([...clean, { tag: [0x0010, 0x0010], vr: "PN", value: "        " }], false)).removed).toEqual([]);
  });

  it("refuses what is not a DICOM file", () => {
    expect(() => cleanDicom(ascii("%PDF-1.4 not a mammogram"))).toThrow(DicomRefused);
    expect(() => cleanDicom(new Uint8Array(4000))).toThrow(/not a DICOM/);
  });

  it("refuses a file cut short before its picture, and one with no picture", () => {
    const file = dicom(fields(), false);
    expect(() => cleanDicom(file.subarray(0, file.length - PICTURE.length - 20))).toThrow(DicomRefused);
    const noPicture = join(new Uint8Array(128), ascii("DICM"), field({ tag: [0x0002, 0x0010], vr: "UI", value: "1.2.840.10008.1.2" }, true), field(fields()[0], false));
    expect(() => cleanDicom(noPicture)).toThrow(/no picture/);
  });

  it("refuses the two storage forms it cannot read", () => {
    expect(() => cleanDicom(dicom(fields(), true, "1.2.840.10008.1.2.2"))).toThrow(/cannot be checked/);
    expect(() => cleanDicom(dicom(fields(), true, "1.2.840.10008.1.2.1.99"))).toThrow(/cannot be checked/);
  });
});
