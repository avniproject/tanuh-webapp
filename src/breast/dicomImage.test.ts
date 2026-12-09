import { describe, expect, it } from "vitest";
import { fitViewport, readDicomImage, renderDicom } from "./dicomImage";
import { DicomRefused } from "./dicomParse";

// A tiny implicit-format DICOM file with a 4-wide, 2-high, 16-bit picture.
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
const el = (group: number, element: number, value: Uint8Array | string) => {
  let v = typeof value === "string" ? ascii(value) : value;
  if (v.length % 2) v = join(v, ascii(" "));
  return join(u16(group), u16(element), u32(v.length), v);
};
const VALUES = [0, 100, 200, 300, 400, 500, 600, 1000];
function file(
  over: Partial<Record<string, Uint8Array | string>> = {},
  syntax = "1.2.840.10008.1.2",
  pixelLength?: number,
  /** One list of values per frame; more than one writes the Number of Frames field. */
  frames: number[][] = [VALUES],
  /** The Number of Frames the header claims, where it should differ from the frames given; 0 or 1 writes none. */
  claimed = frames.length,
  /** More fields, written before the picture. */
  extra: Uint8Array[] = [],
): Uint8Array {
  const f: Record<string, Uint8Array | string> = {
    samples: u16(1),
    photometric: "MONOCHROME2",
    rows: u16(2),
    columns: u16(4),
    bits: u16(16),
    signed: u16(0),
    center: "500",
    width: "1000",
    ...over,
  };
  const preface = join(u16(2), u16(0x10), ascii("UI"), u16(syntax.length + (syntax.length % 2)), ascii(syntax + (syntax.length % 2 ? "\0" : "")));
  const picture = join(...frames.flat().map(u16));
  return join(
    new Uint8Array(128),
    ascii("DICM"),
    preface,
    el(0x0010, 0x0010, "SOMEONE^REAL"), // an odd-length-making field, so the picture starts off an even byte in some builds
    el(0x0028, 0x0002, f.samples),
    el(0x0028, 0x0004, f.photometric),
    ...(claimed > 1 ? [el(0x0028, 0x0008, String(claimed))] : []),
    el(0x0028, 0x0010, f.rows),
    el(0x0028, 0x0011, f.columns),
    el(0x0028, 0x0100, f.bits),
    el(0x0028, 0x0103, f.signed),
    el(0x0028, 0x1050, f.center),
    el(0x0028, 0x1051, f.width),
    ...extra,
    pixelLength === 0xffffffff
      ? // A compressed picture: an empty offset table, one piece, and the end marker.
        join(u16(0x7fe0), u16(0x0010), u32(0xffffffff), u16(0xfffe), u16(0xe000), u32(0), u16(0xfffe), u16(0xe000), u32(picture.length), picture, u16(0xfffe), u16(0xe0dd), u32(0))
      : join(u16(0x7fe0), u16(0x0010), u32(pixelLength ?? picture.length), picture),
  );
}
const draw = (bytes: Uint8Array, window = { center: 500, width: 1000 }, invert = false) => {
  const image = readDicomImage(bytes);
  const out = new Uint8ClampedArray(4 * 2 * 4);
  renderDicom(image, out, 4, 2, fitViewport(image, 4, 2), window, invert);
  return [...out].filter((_, i) => i % 4 === 0); // the red channel of each pixel
};

describe("readDicomImage", () => {
  it("reads the picture's size, values, range and the machine's own window", () => {
    const image = readDicomImage(file());
    expect([image.rows, image.columns]).toEqual([2, 4]);
    expect([...image.pixels]).toEqual(VALUES);
    expect(image.range).toEqual({ min: 0, max: 1000 });
    expect(image.window).toEqual({ center: 500, width: 1000 });
    expect(image.inverted).toBe(false);
  });

  it("takes the first of several windows, and makes one from the picture when the file gives none", () => {
    expect(readDicomImage(file({ center: "300\\700", width: "200\\900" })).window).toEqual({ center: 300, width: 200 });
    expect(readDicomImage(file({ center: "", width: "" })).window).toEqual({ center: 500, width: 1000 });
  });

  it("reads the same picture wherever it starts in the buffer", () => {
    const shifted = join(new Uint8Array(1), file()).subarray(1);
    expect([...readDicomImage(shifted).pixels]).toEqual(VALUES);
  });

  it("refuses a compressed, a colour and a cut-short picture, each with its reason", () => {
    // A compressed picture is stored in pieces of no stated total length.
    expect(() => readDicomImage(file({}, "1.2.840.10008.1.2", 0xffffffff))).toThrow(/compressed/);
    expect(() => readDicomImage(file({ photometric: "RGB", samples: u16(3) }))).toThrow(/colour/);
    expect(() => readDicomImage(file({ rows: u16(200) }))).toThrow(DicomRefused);
    expect(() => readDicomImage(ascii("not a dicom file at all"))).toThrow(/not a DICOM/);
  });
});

/** A sub-record of undefined length, its items holding the fields given. */
const sq = (group: number, element: number, items: Uint8Array[][]) =>
  join(
    u16(group),
    u16(element),
    u32(0xffffffff),
    ...items.map((item) => join(u16(0xfffe), u16(0xe000), u32(0xffffffff), ...item, u16(0xfffe), u16(0xe00d), u32(0))),
    u16(0xfffe),
    u16(0xe0dd),
    u32(0),
  );

describe("what the file says about showing it", () => {
  it("makes the window from the image when the centre is empty but a width is given", () => {
    expect(readDicomImage(file({ center: "", width: "200" })).window).toEqual({ center: 500, width: 1000 });
  });

  it("reads only the stored bits, so a stray high bit does not flatten the image", () => {
    const values = [0, 100, 200, 300, 400, 500, 600, 1000 | 0x8000];
    const bytes = file({}, undefined, undefined, [values], 1, [el(0x0028, 0x0101, u16(12))]);
    expect(readDicomImage(bytes).range.max).toBe(1000);
    expect(draw(bytes)).toEqual(draw(file()));
  });

  it("reads the stored bits where High Bit puts them, not always at the bottom", () => {
    // 12 bits stored in the top of each 16-bit value (High Bit 15): each value is shifted up by 4.
    const values = VALUES.map((v) => v << 4);
    const bytes = file({}, undefined, undefined, [values], 1, [el(0x0028, 0x0101, u16(12)), el(0x0028, 0x0102, u16(15))]);
    expect(readDicomImage(bytes).range.max).toBe(1000);
    expect(draw(bytes)).toEqual(draw(file()));
  });

  it("says so when an enhanced file's frame settings carry a display table", () => {
    const table = sq(0x0028, 0x3010, [[el(0x0028, 0x3003, "MAMMO DISPLAY")]]);
    const shared = sq(0x5200, 0x9229, [[sq(0x0028, 0x9132, [[table]])]]);
    const image = readDicomImage(file({ center: "", width: "" }, undefined, undefined, [VALUES], 1, [shared]));
    expect(image.notes.join(" ")).toMatch(/own display table, which is not applied here/);
  });

  it("applies the sigmoid display setting the machine asks for", () => {
    const bytes = file({}, undefined, undefined, [VALUES], 1, [el(0x0028, 0x1056, "SIGMOID")]);
    const greys = draw(bytes);
    expect(greys[1]).toBe(43); // 255 / (1 + e^1.6); the straight line gives 26
    expect(greys[5]).toBe(128); // the centre is mid-grey either way
  });

  it("says so when the file carries its own display table, which is not applied", () => {
    const table = sq(0x0028, 0x3010, [[el(0x0028, 0x3003, "MAMMO DISPLAY")]]);
    const image = readDicomImage(file({ center: "", width: "" }, undefined, undefined, [VALUES], 1, [table]));
    expect(image.notes.join(" ")).toMatch(/own display table, which is not applied here/);
  });

  it("reads the window from an enhanced file's shared frame settings", () => {
    const shared = sq(0x5200, 0x9229, [[sq(0x0028, 0x9132, [[el(0x0028, 0x1050, "300"), el(0x0028, 0x1051, "200")]])]]);
    const image = readDicomImage(file({ center: "", width: "" }, undefined, undefined, [VALUES], 1, [shared]));
    expect(image.window).toEqual({ center: 300, width: 200 });
  });

  it("reads the frame count from the image size when the file does not state it, and says so", () => {
    const image = readDicomImage(file({}, undefined, undefined, [VALUES, VALUES, VALUES], 0));
    expect(image.frames).toBe(3);
    expect(image.notes.join(" ")).toMatch(/does not say how many frames.*3 were read/);
    expect(readDicomImage(file()).notes).toEqual([]);
  });
});

describe("a file of several frames", () => {
  const plus = (n: number) => VALUES.map((v) => v + n);
  const red = (out: Uint8ClampedArray) => [...out].filter((_, i) => i % 4 === 0);

  it("opens, says how many frames it holds, and draws the one asked for", () => {
    const image = readDicomImage(file({}, undefined, undefined, [VALUES, plus(10), plus(20)]));
    expect(image.frames).toBe(3);
    expect(image.range).toEqual({ min: 0, max: 1020 });
    const out = new Uint8ClampedArray(4 * 2 * 4);
    renderDicom(image, out, 4, 2, fitViewport(image, 4, 2), { center: 500, width: 1000 }, false, 2);
    expect(red(out)).toEqual(draw(file({}, undefined, undefined, [plus(20)])));
  });

  it("says one frame for an ordinary picture", () => {
    expect(readDicomImage(file()).frames).toBe(1);
  });

  it("refuses a file that claims more frames than it holds", () => {
    expect(() => readDicomImage(file({}, undefined, undefined, [VALUES], 3))).toThrow(/cut short/);
  });
});

describe("renderDicom", () => {
  it("maps values through the window: black at its foot, white at its top", () => {
    // A canvas rounds a half to the even number: 76.5 is drawn as 76, 127.5 as 128.
    expect(draw(file())).toEqual([0, 26, 51, 76, 102, 128, 153, 255]);
  });

  it("narrowing the window raises contrast and clips what falls outside it", () => {
    expect(draw(file(), { center: 300, width: 200 })).toEqual([0, 0, 0, 128, 255, 255, 255, 255].map((v) => (v === 128 ? 127 : v)));
  });

  it("draws a MONOCHROME1 picture with black and white swapped, and Invert swaps them back", () => {
    const film = file({ photometric: "MONOCHROME1" });
    expect(draw(film)).toEqual([255, 230, 204, 178, 153, 128, 102, 0]);
    expect(draw(film, { center: 500, width: 1000 }, true)).toEqual(draw(file()));
  });

  it("zooms about the viewport's centre and leaves black outside the picture", () => {
    const image = readDicomImage(file());
    const out = new Uint8ClampedArray(4 * 2 * 4);
    // Twice the fit, centred on the last pixel: the right half of the canvas falls off the picture.
    renderDicom(image, out, 4, 2, { centerX: 4, centerY: 2, scale: 2 }, { center: 500, width: 1000 });
    expect([...out].filter((_, i) => i % 4 === 0)).toEqual([255, 255, 0, 0, 0, 0, 0, 0]);
  });
});
