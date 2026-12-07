import { describe, expect, it } from "vitest";
import { DicomRefused, cleanDicom, describeRemoved } from "./dicomClean";

// A small DICOM file built by hand: the 128-byte lead-in, "DICM", the preface, then the header
// fields and a picture. `explicit` picks which of the two header formats the fields are written in.
type Field = {
  tag: [number, number];
  vr: string;
  value: string | Uint8Array | Field[][] | "undefined-sequence";
  items?: Field[][];
  /** A sub-record whose length, and each item's, is written out rather than closed by end markers. */
  defined?: boolean;
};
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
const LONG = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "SV", "UC", "UN", "UR", "UT", "UV"]);
function field(f: Field, explicit: boolean): Uint8Array {
  const tag = join(u16(f.tag[0]), u16(f.tag[1]));
  if (f.vr === "UN" && f.items) {
    // A sub-record a system did not recognise: written as UN of undefined length, its items in the implicit format.
    const body = join(
      ...f.items.map((item) =>
        join(u16(0xfffe), u16(0xe000), u32(0xffffffff), ...item.map((x) => field(x, false)), u16(0xfffe), u16(0xe00d), u32(0)),
      ),
      u16(0xfffe),
      u16(0xe0dd),
      u32(0),
    );
    return join(tag, ascii("UN"), u16(0), u32(0xffffffff), body);
  }
  if (f.vr === "SQ" && f.defined) {
    const body = join(
      ...(f.items ?? []).map((item) => {
        const inner = join(...item.map((x) => field(x, explicit)));
        return join(u16(0xfffe), u16(0xe000), u32(inner.length), inner);
      }),
    );
    return explicit ? join(tag, ascii("SQ"), u16(0), u32(body.length), body) : join(tag, u32(body.length), body);
  }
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
function dicom(
  fields: Field[],
  explicit: boolean,
  syntax = explicit ? "1.2.840.10008.1.2.1" : "1.2.840.10008.1.2",
  /** Fields after the picture, more preface fields, and what the 128-byte lead-in holds. */
  extra: { after?: Field[]; meta?: Field[]; preamble?: Uint8Array } = {},
): Uint8Array {
  const preface = join(field({ tag: [0x0002, 0x0010], vr: "UI", value: syntax }, true), ...(extra.meta ?? []).map((f) => field(f, true)));
  const picture = field({ tag: [0x7fe0, 0x0010], vr: "OW", value: PICTURE }, explicit);
  const body = join(...fields.map((f) => field(f, explicit)), picture, ...(extra.after ?? []).map((f) => field(f, explicit)));
  const lead = new Uint8Array(128);
  if (extra.preamble) lead.set(extra.preamble);
  return join(lead, ascii("DICM"), preface, body);
}
/** The picture's bytes, wherever they sit in the file. */
const pictureAt = (bytes: Uint8Array) => bytes.findIndex((_, i) => PICTURE.every((b, j) => bytes[i + j] === b));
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
      expect(removed.sort()).toEqual(["her details", "hospital and staff"]);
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
      expect(removed).toEqual(["her details"]);
    });

    it(`blanks the dates and her sex (${format})`, () => {
      const file = dicom(
        [
          { tag: [0x0008, 0x0018], vr: "UI", value: "1.2.826.0.1.3680043.8.498.77" },
          { tag: [0x0008, 0x0020], vr: "DA", value: "20261204" },
          { tag: [0x0008, 0x0031], vr: "TM", value: "101500" },
          { tag: [0x0010, 0x0040], vr: "CS", value: "F" },
        ],
        explicit,
      );
      const { bytes, removed } = cleanDicom(file);
      expect(has(bytes, "20261204")).toBe(false);
      expect(has(bytes, "101500")).toBe(false);
      expect(removed.sort()).toEqual(["dates", "her details"]);
    });

    it(`replaces each UID with a new one of the same length, the same everywhere, and keeps the standard's own (${format})`, () => {
      const sop = "1.3.12.2.1107.5.2.43.67012.2023111512345612345";
      const file = dicom(
        [
          { tag: [0x0008, 0x0016], vr: "UI", value: "1.2.840.10008.5.1.4.1.1.1.2" },
          { tag: [0x0008, 0x0018], vr: "UI", value: sop },
          { tag: [0x0020, 0x000d], vr: "UI", value: "1.2.392.200036.9125.2.20231115" },
          {
            tag: [0x0008, 0x1140],
            vr: "SQ",
            value: "undefined-sequence",
            items: [[{ tag: [0x0008, 0x1155], vr: "UI", value: sop }]],
          },
        ],
        explicit,
        undefined,
        { meta: [{ tag: [0x0002, 0x0003], vr: "UI", value: sop }] },
      );
      const { bytes } = cleanDicom(file);
      const text = new TextDecoder("latin1").decode(bytes);
      expect(text).not.toContain("2023111512345612345");
      expect(text).not.toContain("20231115");
      expect(text).toContain("1.2.840.10008.5.1.4.1.1.1.2"); // the SOP class: the standard's, kept
      expect(text).toContain("1.2.840.10008.1.2"); // the transfer syntax, kept
      const replaced = [...text.matchAll(/2\.25\.[0-9.]+/g)].map((m) => m[0]);
      // The SOP Instance UID appears three times (preface, header, reference) and is replaced the same way each time.
      expect(replaced.filter((u) => u.length === sop.length)).toHaveLength(3);
      expect(new Set(replaced.filter((u) => u.length === sop.length)).size).toBe(1);
      expect(bytes.length).toBe(file.length);
    });

    it(`blanks every private value, text with spaces and numbers with zeros, and keeps the maker's name and the group length (${format})`, () => {
      // A US 65 is the two bytes "A" and NUL: printable, but a number. The standard removes all private values.
      const file = dicom(
        [
          { tag: [0x0029, 0x0000], vr: "UL", value: u32(0x1234) },
          { tag: [0x0029, 0x0010], vr: "LO", value: "SIEMENS CSA HEADER" },
          { tag: [0x0029, 0x1010], vr: "LO", value: "LAKSHMI DEVI" },
          { tag: [0x0029, 0x1020], vr: "OB", value: ascii("Study 20231115 on SN-7741") },
          { tag: [0x0029, 0x1030], vr: "US", value: u16(65) },
        ],
        explicit,
      );
      const { bytes, removed } = cleanDicom(file);
      for (const secret of ["LAKSHMI", "20231115", "SN-7741"]) expect(has(bytes, secret)).toBe(false);
      expect(has(bytes, "SIEMENS CSA HEADER")).toBe(true);
      expect(bytes.findIndex((_, i) => [0x34, 0x12, 0, 0].every((b, j) => bytes[i + j] === b))).toBeGreaterThan(0); // group length kept
      expect(bytes.findIndex((_, i) => [0x41, 0x00].every((b, j) => bytes[i + j] === b) && i > 140)).toBe(-1); // US 65 gone
      expect(removed).toEqual(["private fields"]);
    });

    it(`blanks private text with a line break or in another script (${format})`, () => {
      const file = dicom(
        [
          { tag: [0x0029, 0x0010], vr: "LO", value: "ACME" },
          { tag: [0x0029, 0x1010], vr: "LT", value: "Name: FAKEPERSON\r\nMRN 0042" },
          { tag: [0x0029, 0x1011], vr: "LO", value: new TextEncoder().encode("ಲಕ್ಷ್ಮಿ") },
        ],
        explicit,
      );
      const { bytes } = cleanDicom(file);
      expect(has(bytes, "FAKEPERSON")).toBe(false);
      expect(has(bytes, "MRN 0042")).toBe(false);
      expect(bytes.findIndex((_, i) => [0xe0, 0xb2, 0xb2].every((b, j) => bytes[i + j] === b))).toBe(-1);
    });

    it(`reaches a name inside a private sub-record of stated length (${format})`, () => {
      const nested: Field = { tag: [0x0029, 0x1040], vr: "SQ", value: "undefined-sequence", defined: true, items: [[{ tag: [0x0010, 0x0010], vr: "PN", value: NAME }]] };
      const { bytes } = cleanDicom(dicom([{ tag: [0x0029, 0x0010], vr: "LO", value: "ACME" }, nested], explicit));
      expect(has(bytes, "LAKSHMI")).toBe(false);
    });

    it(`blanks the standard's other identifiers: order numbers, procedure IDs, institution codes, overlays (${format})`, () => {
      const institutionCode: Field = {
        tag: [0x0008, 0x0082],
        vr: "SQ",
        value: "undefined-sequence",
        items: [[{ tag: [0x0008, 0x0104], vr: "LO", value: "City General Hospital" }]],
      };
      const file = dicom(
        [
          institutionCode,
          { tag: [0x0040, 0x1001], vr: "SH", value: "RP-778812" },
          { tag: [0x0040, 0x2016], vr: "LO", value: "ORD-55120" },
          { tag: [0x6000, 0x4000], vr: "LT", value: "Marked by SHARMA" },
        ],
        explicit,
      );
      const { bytes, removed } = cleanDicom(file);
      for (const secret of ["City General Hospital", "RP-778812", "ORD-55120", "SHARMA"]) expect(has(bytes, secret)).toBe(false);
      expect(removed).toContain("overlays");
    });

    it(`blanks fields after the picture, and leaves the picture where it was (${format})`, () => {
      const file = dicom([fields()[0]], explicit, undefined, {
        after: [
          { tag: [0x7fe1, 0x0010], vr: "LO", value: "ACME" },
          { tag: [0x7fe1, 0x1010], vr: "LO", value: "LAKSHMI DEVI" },
        ],
      });
      const { bytes } = cleanDicom(file);
      expect(has(bytes, "LAKSHMI")).toBe(false);
      expect(pictureAt(bytes)).toBe(pictureAt(file));
      expect(bytes.length).toBe(file.length);
    });

    it(`blanks the sending station in the preface and empties the lead-in (${format})`, () => {
      const file = dicom([fields()[0]], explicit, undefined, {
        meta: [{ tag: [0x0002, 0x0016], vr: "AE", value: "CITYGENHOSP_MG1" }],
        preamble: ascii("CITY GENERAL HOSPITAL MAMMO"),
      });
      const { bytes, removed } = cleanDicom(file);
      expect(has(bytes, "CITYGENHOSP_MG1")).toBe(false);
      expect(has(bytes, "CITY GENERAL")).toBe(false);
      expect(has(bytes, "DICM")).toBe(true);
      expect(removed).toContain("machine");
    });

    it(`reaches a name inside a sub-record of stated length (${format})`, () => {
      // VOI LUT Sequence is not on the list itself: the walk has to go in to find the name.
      const nested: Field = { tag: [0x0028, 0x3010], vr: "SQ", value: "undefined-sequence", defined: true, items: [[{ tag: [0x0010, 0x0010], vr: "PN", value: NAME }]] };
      const { bytes, removed } = cleanDicom(dicom([fields()[0], nested], explicit));
      expect(has(bytes, "LAKSHMI")).toBe(false);
      expect(removed).toEqual(["her details"]);
    });

    it(`blanks every text inside a listed sub-record (${format})`, () => {
      const listed: Field = {
        tag: [0x0010, 0x1002], // Other Patient IDs Sequence
        vr: "SQ",
        value: "undefined-sequence",
        defined: true,
        items: [[{ tag: [0x0008, 0x0104], vr: "LO", value: "CITY HOSPITAL MRN" }, { tag: [0x0008, 0x1155], vr: "UI", value: "1.2.3.4.5.6" }]],
      };
      const { bytes } = cleanDicom(dicom([fields()[0], listed], explicit));
      expect(has(bytes, "CITY HOSPITAL MRN")).toBe(false);
      expect(has(bytes, "1.2.3.4.5.6")).toBe(false); // replaced, as every UID is
    });
  }

  it("blanks a field a system marked as unknown (UN), listed or private, in the explicit format", () => {
    const file = dicom(
      [
        { tag: [0x0010, 0x1000], vr: "UN", value: "HOSP-MRN-0042" }, // Other Patient IDs, re-labelled UN
        { tag: [0x0019, 0x0010], vr: "LO", value: "ACME MAMMO" },
        { tag: [0x0019, 0x1010], vr: "UN", value: "FAKEPERSON^ASHA" },
      ],
      true,
    );
    const { bytes, removed } = cleanDicom(file);
    expect(has(bytes, "HOSP-MRN-0042")).toBe(false);
    expect(has(bytes, "FAKEPERSON")).toBe(false);
    expect(removed.sort()).toEqual(["her details", "private fields"]);
  });

  it("reads a sub-record a system marked as unknown (UN, undefined length) and blanks what is inside", () => {
    const un: Field = { tag: [0x0029, 0x1030], vr: "UN", value: "undefined-sequence", items: [[{ tag: [0x0010, 0x0010], vr: "PN", value: NAME }]] };
    const file = dicom([{ tag: [0x0029, 0x0010], vr: "LO", value: "ACME" }, un], true);
    const { bytes } = cleanDicom(file);
    expect(has(bytes, "LAKSHMI")).toBe(false);
    expect(pictureAt(bytes)).toBe(pictureAt(file));
  });

  it("does not refuse an implicit file whose sub-record field holds a plain value", () => {
    // Referenced Image Sequence written, wrongly, as a plain value: the file was accepted before and still is.
    // In the implicit format the value type is not written, so "LO" here only makes the builder write plain bytes.
    const odd = dicom([fields()[0], { tag: [0x0008, 0x1140], vr: "LO", value: "not a sub-record" }], false);
    expect(() => cleanDicom(odd)).not.toThrow();
  });

  describe("UIDs", () => {
    const uids = (bytes: Uint8Array) => [...new TextDecoder("latin1").decode(bytes).matchAll(/[0-9]+(\.[0-9]+)+/g)].map((m) => m[0]);

    it("keeps a UID the de-identification profile does not replace: a maker's own SOP class, a coding scheme", () => {
      const sopClass = "1.3.12.2.1107.5.9.1";
      const scheme = "2.16.840.1.113883.6.96";
      const file = dicom(
        [
          { tag: [0x0008, 0x0016], vr: "UI", value: sopClass },
          { tag: [0x0008, 0x010c], vr: "UI", value: scheme },
          { tag: [0x0008, 0x0018], vr: "UI", value: "1.3.12.2.1107.5.2.43.67012.2023111512345612345" },
        ],
        true,
        undefined,
        { meta: [{ tag: [0x0002, 0x0002], vr: "UI", value: sopClass }] },
      );
      const after = uids(cleanDicom(file).bytes);
      expect(after.filter((u) => u === sopClass)).toHaveLength(2); // preface and header still agree
      expect(after).toContain(scheme);
      expect(after.join(" ")).not.toContain("2023111512345612345");
    });

    it("replaces a UID in a maker's private field", () => {
      const file = dicom([{ tag: [0x0029, 0x0010], vr: "LO", value: "ACME" }, { tag: [0x0029, 0x1020], vr: "UI", value: "1.2.392.200036.9125.20231115" }], true);
      expect(uids(cleanDicom(file).bytes).join(" ")).not.toContain("20231115");
    });

    it("leaves a file it already cleaned as it is", () => {
      const file = dicom([fields()[0], { tag: [0x0020, 0x000d], vr: "UI", value: "1.2.392.200036.9125.2.20231115" }], true);
      const once = cleanDicom(file, { uidSecret: "s" }).bytes;
      expect([...cleanDicom(once, { uidSecret: "s" }).bytes]).toEqual([...once]);
    });

    it("mixes in the browser's secret, so a replacement cannot be rebuilt by guessing the original", () => {
      const file = dicom([fields()[0], { tag: [0x0020, 0x000d], vr: "UI", value: "1.2.392.200036.9125.2.20231115" }], true);
      const study = (secret: string) => uids(cleanDicom(file, { uidSecret: secret }).bytes).find((u) => u.startsWith("2.25."));
      expect(study("one")).toBe(study("one"));
      expect(study("one")).not.toBe(study("two"));
    });
  });

  it("blanks the stations' network addresses in the preface", () => {
    const file = dicom([fields()[0]], true, undefined, {
      meta: [0x0026, 0x0027, 0x0028].map((e) => ({ tag: [0x0002, e] as [number, number], vr: "UR", value: `dicom://10.0.0.${e}:104` })),
    });
    const { bytes, removed } = cleanDicom(file);
    expect(has(bytes, "10.0.0.")).toBe(false);
    expect(removed).toContain("machine");
  });

  it("replaces a UID the same way in two files, so files of one study still belong together", () => {
    const study = { tag: [0x0020, 0x000d] as [number, number], vr: "UI", value: "1.2.392.200036.9125.2.20231115" };
    const a = cleanDicom(dicom([fields()[0], study], true)).bytes;
    const b = cleanDicom(dicom([fields()[0], { tag: [0x0008, 0x0020], vr: "DA", value: "20231115" }, study], true)).bytes;
    const uid = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes).match(/2\.25\.[0-9.]+/)?.[0];
    expect(uid(a)).toBeDefined();
    expect(uid(a)).toBe(uid(b));
  });

  describe("a value that looks like a sub-record but is malformed", () => {
    // Its item claims more than the value holds, or never closes. Reading it as a sub-record would walk
    // into the real fields after it; whatever happens to the value, nothing outside it may change.
    const item = (length: number) => join(u16(0xfffe), u16(0xe000), u32(length));
    const cases: Array<[string, Field]> = [
      ["a private value whose item runs past it", { tag: [0x0029, 0x1010], vr: "LO", value: item(64) }],
      ["a private value whose item never closes", { tag: [0x0029, 0x1010], vr: "LO", value: item(0xffffffff) }],
      ["a listed sub-record whose item runs past it", { tag: [0x0010, 0x1002], vr: "LO", value: item(64) }],
    ];
    for (const [name, odd] of cases) {
      it(`leaves every byte outside it as it was: ${name} (implicit)`, () => {
        const rows: Field = { tag: [0x0028, 0x0010], vr: "US", value: u16(8) };
        const file = dicom([{ tag: [0x0029, 0x0010], vr: "LO", value: "ACME" }, odd, rows], false);
        // The odd field's own tag, as written (little-endian group, then element); its value starts 8 bytes on.
        const [g, e] = odd.tag;
        const oddAt = file.findIndex((_, i) => file[i] === (g & 0xff) && file[i + 1] === g >> 8 && file[i + 2] === (e & 0xff) && file[i + 3] === e >> 8 && i >= 132) + 8;
        expect(oddAt).toBeGreaterThan(132);
        const { bytes } = cleanDicom(file);
        const after = oddAt + 8; // the odd value is 8 bytes; everything from here on must be untouched
        expect([...bytes.subarray(after)]).toEqual([...file.subarray(after)]);
      });
    }
  });

  it("cleans a compressed picture whose pieces run to the end of the file without a closing marker", () => {
    // Some writers stop after the last piece. The pieces are kept as they were; the fields before them are cleaned.
    const pieces = join(u16(0x7fe0), u16(0x0010), ascii("OB"), u16(0), u32(0xffffffff), u16(0xfffe), u16(0xe000), u32(0), u16(0xfffe), u16(0xe000), u32(PICTURE.length), PICTURE);
    const head = dicom(fields(), true, "1.2.840.10008.1.2.4.90");
    const file = join(head.subarray(0, head.length - (12 + PICTURE.length)), pieces);
    const { bytes } = cleanDicom(file);
    expect(has(bytes, "LAKSHMI")).toBe(false);
    expect([...bytes.subarray(bytes.length - PICTURE.length)]).toEqual([...PICTURE]);
  });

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
    expect(() => cleanDicom(noPicture)).toThrow(/no image/);
  });

  it("refuses the two storage forms it cannot read", () => {
    expect(() => cleanDicom(dicom(fields(), true, "1.2.840.10008.1.2.2"))).toThrow(/cannot be read/);
    expect(() => cleanDicom(dicom(fields(), true, "1.2.840.10008.1.2.1.99"))).toThrow(/cannot be read/);
  });
});

describe("describeRemoved", () => {
  it("names what was taken out in one fixed order, joined as a sentence would", () => {
    expect(describeRemoved(["private fields", "dates", "her details"])).toBe("her details, dates and private fields");
    expect(describeRemoved(["machine"])).toBe("machine");
    expect(describeRemoved(["descriptions", "hospital and staff"])).toBe("hospital and staff, and descriptions");
    expect(describeRemoved([])).toBeNull();
  });
});
