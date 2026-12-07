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
  /** The Number of Frames the header claims, where it should differ from the frames given. */
  claimed = frames.length,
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
