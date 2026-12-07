// Reading a DICOM file's header in the browser (PE-317): enough to find each field and the
// picture, for the clean-up before upload (dicomClean.ts) and the viewer (dicomImage.ts).
// It reads the two common layouts, implicit and explicit little-endian, and walks into
// sub-records. It decodes no picture: a compressed one is found and left to its caller.

import { SEQUENCE_TAGS, deidentifyField } from "./deidentifyTags";

export class DicomRefused extends Error {
  constructor(
    message: string,
    /** The whole header was read before the file was refused, so nothing in it went unchecked. */
    readonly headerRead = false,
  ) {
    super(message);
  }
}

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
  /** A field of the file's preface (group 0002), which is always in the explicit format. */
  meta?: boolean;
}

export interface DicomLayout {
  /** The transfer syntax: how the header and the picture are stored. */
  syntax: string;
  /** Where the picture's bytes start, and their length; `null` length for a compressed picture. */
  pixelStart: number;
  pixelLength: number | null;
  /** Where the picture's bytes end, its compressed pieces included. */
  pixelEnd: number;
  /** Bytes after the picture that could not be read as fields, if any: from here to the end of the file. */
  unreadTail: number | null;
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
const isPrivate = (tag: number) => (tag >>> 16) % 2 === 1;

/**
 * Walks every field of a DICOM file, the preface's included and those after the picture, calling
 * `visit` for each one that holds a plain value. Throws DicomRefused for anything that is not a DICOM
 * file it can read from start to picture.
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
  /** A value that begins with an item marker: a sub-record, however its field is labelled. */
  const startsWithItem = (start: number, length: number) => length >= 8 && tagAt(start) === ITEM;

  let steps = 0;
  let picture: { start: number; length: number | null; end: number } | null = null;
  // Where visits go: to the caller, or held back while a value is tried as a sub-record (maybeItems).
  let emit = visit;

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

  /**
   * An end marker inside a value of stated length (`exact`) must be the last thing in it: bytes after
   * it would belong to the value and go unread, so a file that has them is not read.
   */
  const closes = (pos: number, end: number, exact: boolean): number => {
    if (exact && pos + 8 !== end) refuse("This DICOM file has a layout that cannot be read.");
    return pos + 8;
  };

  /** The items of a sub-record, each walked in turn and kept inside `end`. Returns the position after it. */
  const items = (pos: number, end: number, explicit: boolean, within: readonly number[], exact: boolean): number => {
    while (pos < end) {
      const tag = tagAt(pos);
      need(pos, 8);
      const length = view.getUint32(pos + 4, true);
      if (tag === SEQUENCE_END) return closes(pos, end, exact);
      if (tag !== ITEM) refuse("This DICOM file has a layout that cannot be read.");
      if (length === UNDEFINED) pos = elements(pos + 8, end, explicit, within, false);
      else {
        // An item may not claim more than the value it sits in.
        if (pos + 8 + length > end) refuse("This DICOM file has a layout that cannot be read.");
        elements(pos + 8, pos + 8 + length, explicit, within, true);
        pos = pos + 8 + length;
      }
    }
    return pos;
  };

  /**
   * A compressed picture's pieces, skipped unread; each piece's bytes are handed to `piece` when given.
   * Returns the position after their closing marker; a file that ends without one may be cut short
   * between two pieces, and is refused.
   */
  const fragments = (pos: number, piece?: (start: number, length: number) => void): number => {
    for (;;) {
      const tag = tagAt(pos);
      need(pos, 8);
      const length = view.getUint32(pos + 4, true);
      if (tag === SEQUENCE_END) return pos + 8;
      if (tag !== ITEM || length === UNDEFINED) refuse("This DICOM file has a layout that cannot be read.");
      need(pos + 8, length);
      if (piece && length > 0) piece(pos + 8, length);
      pos = pos + 8 + length;
    }
  };

  /**
   * A value of stated length that may be a sub-record nobody labelled as one: a private field, a
   * field a system marked unknown (UN), or a sub-record field of an implicit file. Walked as one if it
   * reads as one; otherwise it is a plain value.
   */
  const maybeItems = (tag: number, start: number, length: number, explicit: boolean, vr: string | null, within: readonly number[]) => {
    if (startsWithItem(start, length)) {
      // Tried as a sub-record with its visits held back: they reach the caller only if the whole value
      // reads as one. A malformed value is then a plain value, and nothing outside it is touched.
      const held: DicomElement[] = [];
      const caller = emit;
      emit = (el) => held.push(el);
      try {
        items(start, start + length, explicit, [...within, tag], true);
        emit = caller;
        held.forEach((el) => emit(el));
        return;
      } catch (err) {
        emit = caller;
        if (!(err instanceof DicomRefused)) throw err;
        // As a plain value it is blanked whole only if it is private or listed. A standard sub-record
        // that is neither would go out as it is, with whatever it holds: the file is not read.
        if (!isPrivate(tag) && !deidentifyField(tag)) throw err;
      }
    }
    emit({ tag, start, length, vr, depth: within.length, within });
  };

  /** Elements from pos to end; `exact` when end is a stated length. Returns the position after the last. */
  const elements = (pos: number, end: number, explicit: boolean, within: readonly number[], exact: boolean): number => {
    while (pos < end) {
      if (++steps > 200_000) refuse("This DICOM file is too unusual to read.");
      const tag = tagAt(pos);
      if (tag === ITEM_END || tag === SEQUENCE_END) {
        // Outside any sub-record an end marker closes nothing: what follows it would go unread.
        if (within.length === 0) refuse("This DICOM file has a layout that cannot be read.");
        return closes(pos, end, exact);
      }
      const { start, length, vr } = header(pos, explicit);
      if (tag === PIXEL_DATA && length === UNDEFINED) {
        // A compressed picture. The file's own is skipped unread. One inside a sub-record (a thumbnail)
        // is not the image: each piece is visited like a value, so the cleaner can blank it.
        const after =
          within.length === 0
            ? fragments(start)
            : fragments(start, (at, size) => emit({ tag, start: at, length: size, vr: "OB", depth: within.length, within }));
        if (within.length === 0) picture = { start, length: null, end: after };
        pos = after;
        continue;
      }
      if (tag === PIXEL_DATA && within.length === 0) {
        need(start, length);
        picture = { start, length, end: start + length };
        pos = start + length;
        continue;
      }
      if (length === UNDEFINED) {
        // A field a system marked unknown (UN) holds its sub-record in the implicit format (PS3.5 6.2.2).
        // It is closed by its own marker, and kept inside the item it sits in.
        pos = items(start, end, vr === "UN" ? false : explicit, [...within, tag], false);
        continue;
      }
      need(start, length);
      // A field may not claim more than the item it sits in.
      if (start + length > end) refuse("This DICOM file has a layout that cannot be read.");
      if (vr === "SQ") items(start, start + length, explicit, [...within, tag], true);
      else if (vr === "UN") maybeItems(tag, start, length, false, vr, within);
      else if (vr === null && (SEQUENCE_TAGS.has(tag) || isPrivate(tag))) maybeItems(tag, start, length, explicit, vr, within);
      else emit({ tag, start, length, vr, depth: within.length, within });
      pos = start + length;
    }
    return pos;
  };

  // The file's own preface (group 0002) is always in the explicit format and says how the rest is written.
  let pos = 132;
  let syntax = "";
  while (pos + 8 <= size && view.getUint16(pos, true) === 0x0002) {
    const tag = tagAt(pos);
    const { start, length, vr } = header(pos, true);
    if (length === UNDEFINED) refuse("This DICOM file has a layout that cannot be read.");
    need(start, length);
    if (tag === 0x00020010) syntax = dicomText(bytes, start, length);
    emit({ tag, start, length, vr, depth: 0, within: [], meta: true });
    pos = start + length;
  }
  if (UNREADABLE.has(syntax)) refuse("This DICOM file is stored in a form that cannot be read here.");
  // A file that does not say is in the default format, which is the implicit one.
  const explicit = syntax !== IMPLICIT_LITTLE_ENDIAN && syntax !== "";
  let unreadTail: number | null = null;
  try {
    elements(pos, size, explicit, [], false);
  } catch (err) {
    // What follows the picture is not needed to read the file: if it cannot be read as fields, the
    // caller is told where it starts, so it can be blanked whole.
    const found = picture as { start: number; length: number | null; end: number } | null;
    if (!(err instanceof DicomRefused) || !found || found.length === null) throw err;
    unreadTail = found.end;
  }
  const found = picture as { start: number; length: number | null; end: number } | null;
  if (!found) throw new DicomRefused("This DICOM file has no image in it.", true);
  return { syntax: syntax || IMPLICIT_LITTLE_ENDIAN, pixelStart: found.start, pixelLength: found.length, pixelEnd: found.end, unreadTail };
}

/** A text value, without the padding DICOM adds to make its length even. */
export function dicomText(bytes: Uint8Array, start: number, length: number): string {
  let out = "";
  for (let i = start; i < start + length; i++) out += String.fromCharCode(bytes[i]);
  return out.replace(/[\0 ]+$/, "").trim();
}
