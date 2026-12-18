// The image inside a DICOM file, read and drawn in the browser (PE-317). It handles what a
// mammography unit writes when it does not compress: greyscale, 8 or 16 bits a pixel, little-endian,
// one frame or several (a stack, such as a tomosynthesis or an MR series, is drawn one frame at a
// time). The sample record of 4 Dec 2026 is one such frame. A compressed or colour image is refused
// with a plain reason, and the file can still be downloaded.
//
// What the file says about showing the image is followed where this viewer can: the window (top-level
// or an enhanced file's shared frame settings), the rescale, Bits Stored and High Bit, and the sigmoid
// display function. A display table (VOI LUT Sequence) is not applied, and the viewer says so.
import { DicomRefused, EXPLICIT_LITTLE_ENDIAN, IMPLICIT_LITTLE_ENDIAN, dicomText, walkDicom } from "./dicomParse";

export interface DicomImage {
  rows: number;
  columns: number;
  /** How many frames the file holds; 1 for an ordinary image. */
  frames: number;
  /** One value per pixel, row by row, frame after frame, as stored. */
  pixels: Uint8Array | Uint16Array | Int16Array;
  /** How many of each value's bits are the image (Bits Stored); the rest are ignored. */
  bitsStored: number;
  /** How far up the stored bits sit in each value: High Bit + 1 − Bits Stored, 0 when they start at the bottom. */
  shift: number;
  /** Values are signed numbers (Pixel Representation 1). */
  signed: boolean;
  /** Stored value × slope + intercept is the value the window applies to. */
  slope: number;
  intercept: number;
  /** MONOCHROME1: the largest value is drawn black, as on a film. */
  inverted: boolean;
  /** The brightness window the machine suggests, or one covering every value in the image. */
  window: Window;
  /** How values map to greys across the window: a straight line, or the sigmoid curve the machine asks for. */
  curve: "LINEAR" | "SIGMOID";
  /** The lowest and highest value in the image, for the sliders' range. */
  range: { min: number; max: number };
  /** What the viewer could not follow, or had to work out itself, said in plain words. */
  notes: string[];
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
  bitsStored: 0x00280101,
  highBit: 0x00280102,
  signed: 0x00280103,
  windowCenter: 0x00281050,
  windowWidth: 0x00281051,
  intercept: 0x00281052,
  slope: 0x00281053,
  curve: 0x00281056,
} as const;
const NUMBERS = new Set<number>([TAG.rows, TAG.columns, TAG.bitsAllocated, TAG.bitsStored, TAG.highBit, TAG.signed, TAG.samples]);
const TEXTS = new Set<number>([TAG.photometric, TAG.frames, TAG.windowCenter, TAG.windowWidth, TAG.intercept, TAG.slope, TAG.curve]);
/** Settings an enhanced file keeps in its frame groups rather than at the top. */
const FRAME_SETTINGS = new Set<number>([TAG.windowCenter, TAG.windowWidth, TAG.intercept, TAG.slope, TAG.curve]);
const SHARED_FRAME_GROUPS = 0x52009229;
const PER_FRAME_GROUPS = 0x52009230;
const VOI_LUT_SEQUENCE = 0x00283010;

/** The first number of a value ("2048\\4096" gives 2048), or null for a blank or unreadable one. */
function firstNumber(text: string | undefined): number | null {
  const first = (text ?? "").split("\\")[0].trim();
  if (!first) return null;
  const n = Number(first);
  return Number.isFinite(n) ? n : null;
}

/** A stored value with only its Bits Stored kept, taken from where High Bit puts them, sign-extended for signed images. */
export function storedValue(v: number, bitsStored: number, signed: boolean, shift = 0): number {
  if (bitsStored >= 16) return v;
  const mask = (1 << bitsStored) - 1;
  const raw = ((v & 0xffff) >> shift) & mask;
  return signed && raw & (1 << (bitsStored - 1)) ? raw - (1 << bitsStored) : raw;
}

export function readDicomImage(input: ArrayBuffer | Uint8Array): DicomImage {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const numbers = new Map<number, number>();
  const texts = new Map<number, string>();
  const frameTexts = new Map<number, string>();
  let displayTable = false;
  const layout = walkDicom(bytes, ({ tag, start, length, depth, within, meta }) => {
    if (meta) return;
    if (within.includes(VOI_LUT_SEQUENCE)) displayTable = true;
    if (depth !== 0) {
      // An enhanced file's window and rescale: from the shared frame groups, else the first frame's.
      const group = within[0];
      if ((group === SHARED_FRAME_GROUPS || group === PER_FRAME_GROUPS) && FRAME_SETTINGS.has(tag)) {
        const key = group === SHARED_FRAME_GROUPS ? tag : -tag;
        if (!frameTexts.has(key)) frameTexts.set(key, dicomText(bytes, start, length));
      }
      return; // anything else inside a sub-record (a thumbnail's size, say) is not the image's
    }
    if (NUMBERS.has(tag)) {
      if (length >= 2) numbers.set(tag, view.getUint16(start, true));
    } else if (TEXTS.has(tag)) {
      texts.set(tag, dicomText(bytes, start, length));
    }
  });
  /** A setting: top-level first, then the shared frame groups, then the first frame's. */
  const setting = (tag: number): string | undefined => {
    const top = texts.get(tag);
    if (top !== undefined && top.trim() !== "") return top;
    return frameTexts.get(tag) ?? frameTexts.get(-tag);
  };
  const refuse = (why: string): never => {
    throw new DicomRefused(why);
  };
  if (layout.pixelLength === null || (layout.syntax !== IMPLICIT_LITTLE_ENDIAN && layout.syntax !== EXPLICIT_LITTLE_ENDIAN)) {
    refuse("This image is stored compressed, which cannot be shown here yet. Download the file to open it in a DICOM viewer.");
  }
  const rows = numbers.get(TAG.rows) ?? 0;
  const columns = numbers.get(TAG.columns) ?? 0;
  const bits = numbers.get(TAG.bitsAllocated) ?? 0;
  const photometric = texts.get(TAG.photometric) ?? "";
  if (!rows || !columns) refuse("This DICOM file does not say how large its image is.");
  if (!photometric) refuse("This image's format cannot be shown here yet. Download the file to open it in a DICOM viewer.");
  if ((numbers.get(TAG.samples) ?? 1) !== 1 || !photometric.startsWith("MONOCHROME")) {
    refuse("This is a colour image, which cannot be shown here yet. Download the file to open it in a DICOM viewer.");
  }
  if (bits !== 8 && bits !== 16) refuse("This image's format cannot be shown here yet. Download the file to open it in a DICOM viewer.");

  const notes: string[] = [];
  const frameBytes = rows * columns * (bits / 8);
  const pixelLength = layout.pixelLength as number;
  const stated = Number(texts.get(TAG.frames));
  let frames: number;
  if (Number.isInteger(stated) && stated >= 1) {
    frames = stated;
  } else {
    // No usable frame count: as many whole frames as the image data holds (a one-byte pad is allowed).
    frames = Math.max(1, Math.floor(pixelLength / frameBytes));
    if (frames > 1) notes.push(`The file does not say how many frames it holds; ${frames} were read from the image size.`);
  }
  const count = rows * columns * frames;
  if (pixelLength < count * (bits / 8)) refuse("This DICOM file's image is cut short.");

  let pixels: DicomImage["pixels"];
  if (bits === 8) {
    pixels = bytes.subarray(layout.pixelStart, layout.pixelStart + count);
  } else {
    // A typed array must start on an even byte; a file's image often does not, so it is copied then.
    const at = bytes.byteOffset + layout.pixelStart;
    const buffer = at % 2 === 0 ? bytes.buffer : bytes.slice(layout.pixelStart, layout.pixelStart + count * 2).buffer;
    const offset = at % 2 === 0 ? at : 0;
    pixels = numbers.get(TAG.signed) === 1 ? new Int16Array(buffer, offset, count) : new Uint16Array(buffer, offset, count);
  }
  const signed = numbers.get(TAG.signed) === 1;
  const bitsStored = Math.min(bits, numbers.get(TAG.bitsStored) || bits);
  // High Bit is normally Bits Stored − 1 (bits at the bottom); one that would push them past the value is ignored.
  const highBit = numbers.get(TAG.highBit) ?? bitsStored - 1;
  const shift = highBit >= bitsStored - 1 && highBit < bits ? highBit + 1 - bitsStored : 0;
  // A coarse pass is enough for the range: every 7th pixel of a 28-million-pixel image, across every frame.
  let min = Infinity;
  let max = -Infinity;
  const stride = Math.max(1, Math.floor(count / 4_000_000));
  for (let i = 0; i < count; i += stride) {
    const v = storedValue(pixels[i], bitsStored, signed, shift);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const slope = firstNumber(setting(TAG.slope)) || 1;
  const intercept = firstNumber(setting(TAG.intercept)) ?? 0;
  const range = { min: min * slope + intercept, max: max * slope + intercept };
  // A window value may be a list ("2048\\4096"): the first is the one the machine means first.
  const center = firstNumber(setting(TAG.windowCenter));
  const width = firstNumber(setting(TAG.windowWidth));
  const window: Window =
    center !== null && width !== null && width > 0
      ? { center, width }
      : { center: (range.min + range.max) / 2, width: Math.max(1, range.max - range.min) };
  if (displayTable && (center === null || width === null)) {
    notes.push("The file carries its own display table, which is not applied here; brightness is set from the image's values.");
  }
  const curve = (setting(TAG.curve) ?? "").trim().toUpperCase() === "SIGMOID" ? "SIGMOID" : "LINEAR";
  return { rows, columns, frames, pixels, bitsStored, shift, signed, slope, intercept, inverted: photometric === "MONOCHROME1", window, curve, range, notes };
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
  const { rows, columns, pixels, slope, intercept, bitsStored, shift, signed, curve } = image;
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
        const value = storedValue(pixels[base + sx[x]], bitsStored, signed, shift) * slope + intercept;
        if (curve === "SIGMOID") {
          grey = 255 / (1 + Math.exp((-4 * (value - window.center)) / Math.max(window.width, 1e-6)));
        } else {
          const v = (value - low) * gain;
          grey = v <= 0 ? 0 : v >= 255 ? 255 : v;
        }
        if (flip) grey = 255 - grey;
      }
      out[o] = out[o + 1] = out[o + 2] = grey;
      out[o + 3] = 255;
      o += 4;
    }
  }
}
