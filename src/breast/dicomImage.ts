// The picture inside a DICOM file, read and drawn in the browser (PE-317). It handles what a
// mammography unit writes when it does not compress: greyscale, 8 or 16 bits a pixel, little-endian,
// one frame or several (a stack, such as a tomosynthesis or an MR series, is drawn one frame at a
// time). The sample record of 4 Dec 2026 is one such frame. A compressed or colour picture is
// refused with a plain reason, and the file can still be downloaded.
import { DicomRefused, EXPLICIT_LITTLE_ENDIAN, IMPLICIT_LITTLE_ENDIAN, dicomText, walkDicom } from "./dicomParse";

export interface DicomImage {
  rows: number;
  columns: number;
  /** How many frames the file holds; 1 for an ordinary picture. */
  frames: number;
  /** One value per pixel, row by row, frame after frame, as stored. */
  pixels: Uint8Array | Uint16Array | Int16Array;
  /** Stored value × slope + intercept is the value the window applies to. */
  slope: number;
  intercept: number;
  /** MONOCHROME1: the largest value is drawn black, as on a film. */
  inverted: boolean;
  /** The brightness window the machine suggests, or one covering every value in the picture. */
  window: Window;
  /** The lowest and highest value in the picture, for the sliders' range. */
  range: { min: number; max: number };
}

/** Values at `center` are mid-grey; `width` is the span from black to white. */
export interface Window {
  center: number;
  width: number;
}

const TAG = {
  samples: 0x00280002,
  photometric: 0x00280004,
  frames: 0x00280008,
  rows: 0x00280010,
  columns: 0x00280011,
  bitsAllocated: 0x00280100,
  signed: 0x00280103,
  windowCenter: 0x00281050,
  windowWidth: 0x00281051,
  intercept: 0x00281052,
  slope: 0x00281053,
} as const;

export function readDicomImage(input: ArrayBuffer | Uint8Array): DicomImage {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numbers = new Map<number, number>();
  const texts = new Map<number, string>();
  const layout = walkDicom(bytes, ({ tag, start, length, depth }) => {
    if (depth !== 0) return; // a thumbnail inside a sub-record has its own size
    if (tag === TAG.rows || tag === TAG.columns || tag === TAG.bitsAllocated || tag === TAG.signed || tag === TAG.samples) {
      if (length >= 2) numbers.set(tag, view.getUint16(start, true));
    } else if (Object.values(TAG).includes(tag as (typeof TAG)[keyof typeof TAG])) {
      texts.set(tag, dicomText(bytes, start, length));
    }
  });
  const refuse = (why: string): never => {
    throw new DicomRefused(why);
  };
  if (layout.pixelLength === null || (layout.syntax !== IMPLICIT_LITTLE_ENDIAN && layout.syntax !== EXPLICIT_LITTLE_ENDIAN)) {
    refuse("This picture is stored compressed, which cannot be shown here yet. Download it to open it in a DICOM viewer.");
  }
  const rows = numbers.get(TAG.rows) ?? 0;
  const columns = numbers.get(TAG.columns) ?? 0;
  const bits = numbers.get(TAG.bitsAllocated) ?? 0;
  const photometric = texts.get(TAG.photometric) ?? "";
  if (!rows || !columns) refuse("This DICOM file does not say how large its picture is.");
  if ((numbers.get(TAG.samples) ?? 1) !== 1 || !photometric.startsWith("MONOCHROME")) {
    refuse("This is a colour picture, which cannot be shown here yet. Download it to open it in a DICOM viewer.");
  }
  if (bits !== 8 && bits !== 16) refuse("This picture's format cannot be shown here yet. Download it to open it in a DICOM viewer.");
  const frames = Math.max(1, Math.floor(Number(texts.get(TAG.frames) ?? "1")) || 1);
  const count = rows * columns * frames;
  if ((layout.pixelLength as number) < count * (bits / 8)) refuse("This DICOM file's picture is cut short.");

  let pixels: DicomImage["pixels"];
  if (bits === 8) {
    pixels = bytes.subarray(layout.pixelStart, layout.pixelStart + count);
  } else {
    // A typed array must start on an even byte; a file's picture often does not, so it is copied then.
    const at = bytes.byteOffset + layout.pixelStart;
    const buffer = at % 2 === 0 ? bytes.buffer : bytes.slice(layout.pixelStart, layout.pixelStart + count * 2).buffer;
    const offset = at % 2 === 0 ? at : 0;
    pixels = numbers.get(TAG.signed) === 1 ? new Int16Array(buffer, offset, count) : new Uint16Array(buffer, offset, count);
  }
  // A coarse pass is enough for the range: every 7th pixel of a 28-million-pixel picture, across every frame.
  let min = Infinity;
  let max = -Infinity;
  const stride = Math.max(1, Math.floor(count / 4_000_000));
  for (let i = 0; i < count; i += stride) {
    const v = pixels[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const slope = Number(texts.get(TAG.slope) ?? "1") || 1;
  const intercept = Number(texts.get(TAG.intercept) ?? "0") || 0;
  const range = { min: min * slope + intercept, max: max * slope + intercept };
  // A window value may be a list ("2048\\4096"): the first is the one the machine means first.
  const first = (tag: number) => Number((texts.get(tag) ?? "").split("\\")[0]);
  const center = first(TAG.windowCenter);
  const width = first(TAG.windowWidth);
  const window: Window =
    Number.isFinite(center) && Number.isFinite(width) && width > 0 && texts.has(TAG.windowCenter)
      ? { center, width }
      : { center: (range.min + range.max) / 2, width: Math.max(1, range.max - range.min) };
  return { rows, columns, frames, pixels, slope, intercept, inverted: photometric === "MONOCHROME1", window, range };
}

/** What part of the picture a canvas shows: the picture pixel at the canvas's centre, and canvas pixels per picture pixel. */
export interface Viewport {
  centerX: number;
  centerY: number;
  scale: number;
}

/** The viewport that shows the whole picture inside a canvas of this size. */
export function fitViewport(image: Pick<DicomImage, "rows" | "columns">, width: number, height: number): Viewport {
  return { centerX: image.columns / 2, centerY: image.rows / 2, scale: Math.min(width / image.columns, height / image.rows) };
}

/**
 * Draws the part of the picture the viewport shows into RGBA bytes for a canvas, through the
 * brightness window. Outside the picture is black. `invert` flips black and white on top of the
 * file's own setting.
 */
export function renderDicom(
  image: DicomImage,
  out: Uint8ClampedArray,
  width: number,
  height: number,
  viewport: Viewport,
  window: Window,
  invert = false,
  /** Which frame of a file holding several, counted from 0. */
  frame = 0,
): void {
  const { rows, columns, pixels, slope, intercept } = image;
  const first = Math.min(Math.max(0, Math.floor(frame)), image.frames - 1) * rows * columns;
  const low = window.center - window.width / 2;
  const gain = 255 / Math.max(window.width, 1e-6);
  const flip = image.inverted !== invert;
  const step = 1 / viewport.scale;
  const x0 = viewport.centerX - (width / 2) * step;
  const y0 = viewport.centerY - (height / 2) * step;
  // Each canvas column's picture column is worked out once, not once per pixel.
  const sx = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    const c = Math.floor(x0 + (x + 0.5) * step);
    sx[x] = c >= 0 && c < columns ? c : -1;
  }
  let o = 0;
  for (let y = 0; y < height; y++) {
    const r = Math.floor(y0 + (y + 0.5) * step);
    const inside = r >= 0 && r < rows;
    const base = first + r * columns;
    for (let x = 0; x < width; x++) {
      let grey = 0;
      if (inside && sx[x] >= 0) {
        const v = (pixels[base + sx[x]] * slope + intercept - low) * gain;
        grey = v <= 0 ? 0 : v >= 255 ? 255 : v;
        if (flip) grey = 255 - grey;
      }
      out[o] = out[o + 1] = out[o + 2] = grey;
      out[o + 3] = 255;
      o += 4;
    }
  }
}
