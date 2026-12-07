// Reading a DICOM file's header in the browser (PE-317): enough to find each field and the
// picture, for the clean-up before upload (dicomClean.ts) and the viewer (dicomImage.ts).
// It reads the two common layouts, implicit and explicit little-endian, and walks into
// sub-records. It decodes no picture: a compressed one is found and left to its caller.

import { SEQUENCE_TAGS } from "./deidentifyTags";

export class DicomRefused extends Error {}

export interface DicomElement {
  /** Group and element as one number: 0x00100010 is the patient's name. */
  tag: number;
  /** Where the value starts in the file, and how many bytes it is. */
  start: number;
  length: number;
  /** The value's type, where the file states it. */
  vr: string | null;
  /** 0 for the file's own fields; more for a field inside a sub-record. */
  depth: number;
  /** The tags of the sub-records it sits inside, outermost first; empty for the file's own fields. */
  within: readonly number[];
}

export interface DicomLayout {
  /** The transfer syntax: how the header and the picture are stored. */
  syntax: string;
  /** Where the picture's bytes start, and their length; `null` length for a compressed picture. */
  pixelStart: number;
  pixelLength: number | null;
}

export const PIXEL_DATA = 0x7fe00010;
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;
const UNDEFINED = 0xffffffff;
/** Value types whose length is written in four bytes after two reserved ones. */
const LONG_VR = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "SV", "UC", "UN", "UR", "UT", "UV"]);
export const IMPLICIT_LITTLE_ENDIAN = "1.2.840.10008.1.2";
export const EXPLICIT_LITTLE_ENDIAN = "1.2.840.10008.1.2.1";
const UNREADABLE = new Set(["1.2.840.10008.1.2.2", "1.2.840.10008.1.2.1.99"]); // big-endian, deflated

/**
 * Walks every field of a DICOM file up to its picture, calling `visit` for each one that holds a
 * plain value. Throws DicomRefused for anything that is not a DICOM file it can read from start to
 * picture.
 */
export function walkDicom(bytes: Uint8Array, visit: (element: DicomElement) => void): DicomLayout {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = bytes.byteLength;
  const refuse = (why: string): never => {
    throw new DicomRefused(why);
  };
  if (size < 140 || String.fromCharCode(bytes[128], bytes[129], bytes[130], bytes[131]) !== "DICM") {
    refuse("This is not a DICOM file.");
  }
  const need = (pos: number, count: number) => {
    if (pos < 0 || pos + count > size) refuse("This DICOM file is cut short or damaged.");
  };
  const tagAt = (pos: number) => (need(pos, 4), view.getUint16(pos, true) * 0x10000 + view.getUint16(pos + 2, true));

  let steps = 0;
  let picture: { start: number; length: number | null } | null = null;

  /** One element's header: where its value starts and how long it is. */
  const header = (pos: number, explicit: boolean): { start: number; length: number; vr: string | null } => {
    need(pos, 8);
    if (!explicit) return { start: pos + 8, length: view.getUint32(pos + 4, true), vr: null };
    const vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
    if (LONG_VR.has(vr)) {
      need(pos, 12);
      return { start: pos + 12, length: view.getUint32(pos + 8, true), vr };
    }
    return { start: pos + 8, length: view.getUint16(pos + 6, true), vr };
  };

  /** The items of a sub-record, each walked in turn. Returns the position after it. */
  const items = (pos: number, end: number, explicit: boolean, within: readonly number[]): number => {
    while (pos < end && !picture) {
      const tag = tagAt(pos);
      need(pos, 8);
      const length = view.getUint32(pos + 4, true);
      if (tag === SEQUENCE_END) return pos + 8;
      if (tag !== ITEM) refuse("This DICOM file has a layout that cannot be read.");
      if (length === UNDEFINED) pos = elements(pos + 8, size, explicit, within);
      else {
        elements(pos + 8, pos + 8 + length, explicit, within);
        pos = pos + 8 + length;
      }
    }
    return pos;
  };

  /** Elements from pos to end. Returns the position after the last. */
  const elements = (pos: number, end: number, explicit: boolean, within: readonly number[]): number => {
    while (pos < end && !picture) {
      if (++steps > 200_000) refuse("This DICOM file is too unusual to read.");
      const tag = tagAt(pos);
      if (tag === ITEM_END || tag === SEQUENCE_END) return pos + 8;
      const { start, length, vr } = header(pos, explicit);
      if (tag === PIXEL_DATA && within.length === 0) {
        if (length !== UNDEFINED) need(start, length);
        picture = { start, length: length === UNDEFINED ? null : length };
        return pos;
      }
      if (length === UNDEFINED) {
        pos = items(start, size, explicit, [...within, tag]);
        continue;
      }
      need(start, length);
      // An implicit file does not say which fields are sub-records; the dictionary does.
      if (vr === "SQ" || (vr === null && SEQUENCE_TAGS.has(tag))) items(start, start + length, explicit, [...within, tag]);
      else visit({ tag, start, length, vr, depth: within.length, within });
      pos = start + length;
    }
    return pos;
  };

  // The file's own preface (group 0002) is always in the explicit format and says how the rest is written.
  let pos = 132;
  let syntax = "";
  while (pos + 8 <= size && view.getUint16(pos, true) === 0x0002) {
    const { start, length } = header(pos, true);
    if (length === UNDEFINED) refuse("This DICOM file has a layout that cannot be read.");
    need(start, length);
    if (tagAt(pos) === 0x00020010) syntax = dicomText(bytes, start, length);
    pos = start + length;
  }
  if (UNREADABLE.has(syntax)) refuse("This DICOM file is stored in a form that cannot be read here.");
  // A file that does not say is in the default format, which is the implicit one.
  elements(pos, size, syntax !== IMPLICIT_LITTLE_ENDIAN && syntax !== "", []);
  const found = picture as { start: number; length: number | null } | null;
  if (!found) return refuse("This DICOM file has no picture in it.");
  return { syntax: syntax || IMPLICIT_LITTLE_ENDIAN, pixelStart: found.start, pixelLength: found.length };
}

/** A text value, without the padding DICOM adds to make its length even. */
export function dicomText(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length; i++) out += String.fromCharCode(bytes[i]);
  return out.replace(/[\0 ]+$/, "").trim();
}
