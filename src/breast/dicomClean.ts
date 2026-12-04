// PE-317: a mammogram file names the woman inside it. A DICOM file carries her name, her hospital
// number, the hospital and the staff in its header, whatever the file itself is called, and the
// sample record the imaging team sent on 4 Dec 2026 had all of them filled in. So before a DICOM
// file leaves the computer, the header is read here, in the browser, and those fields are blanked.
// The picture is not touched. A file whose header cannot be read is not uploaded at all.
//
// What this cannot do: see a name printed into the picture itself, or reach a field tucked inside a
// fixed-length sub-record of an implicit-format file. The line under every upload zone still stands.

/** The header fields that say who she is, where she was seen and by whom. */
const IDENTIFYING: Record<number, string> = {
  0x00100010: "patient name",
  0x00100020: "patient ID",
  0x00100030: "date of birth",
  0x00100032: "time of birth",
  0x00101000: "other patient IDs",
  0x00101001: "other patient names",
  0x00101005: "birth name",
  0x00101040: "address",
  0x00101060: "mother's birth name",
  0x00102154: "phone number",
  0x00102160: "ethnic group",
  0x00104000: "patient comments",
  0x00101090: "medical record locator",
  0x00080050: "accession number",
  0x00080080: "hospital name",
  0x00080081: "hospital address",
  0x00080090: "referring doctor",
  0x00080092: "referring doctor's address",
  0x00080094: "referring doctor's phone",
  0x00081010: "station name",
  0x00081040: "department",
  0x00081048: "doctor of record",
  0x00081050: "performing doctor",
  0x00081060: "reading doctor",
  0x00081070: "operator",
  0x00200010: "study ID",
  0x00321032: "requesting doctor",
};

const PIXEL_DATA = 0x7fe00010;
const ITEM = 0xfffee000;
const ITEM_END = 0xfffee00d;
const SEQUENCE_END = 0xfffee0dd;
const UNDEFINED = 0xffffffff;
/** Value types whose length is written in four bytes after two reserved ones. */
const LONG_VR = new Set(["OB", "OD", "OF", "OL", "OV", "OW", "SQ", "SV", "UC", "UN", "UR", "UT", "UV"]);
const IMPLICIT = "1.2.840.10008.1.2";
const UNREADABLE = new Set(["1.2.840.10008.1.2.2", "1.2.840.10008.1.2.1.99"]); // big-endian, deflated

export class DicomRefused extends Error {}

export interface CleanedDicom {
  /** The same file with its identifying header fields blanked. */
  bytes: Uint8Array;
  /** What was found filled in and blanked, in words, for the note under the upload zone. */
  removed: string[];
}

/**
 * Blanks the identifying header fields of a DICOM file, in place: each is overwritten with spaces
 * of the same length, so nothing else in the file moves. Throws DicomRefused for anything that is
 * not a DICOM file this can read from start to picture.
 */
export function cleanDicom(input: ArrayBuffer | Uint8Array): CleanedDicom {
  // Always a copy: the bytes handed in are never changed.
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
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
  const text = (pos: number, length: number) => {
    need(pos, length);
    return String.fromCharCode(...bytes.subarray(pos, pos + length)).replace(/[\0 ]+$/, "");
  };

  const removed = new Set<string>();
  let steps = 0;
  let reachedPicture = false;

  /** One element's header: where its value starts and how long it is. */
  const header = (pos: number, explicit: boolean): { start: number; length: number; vr: string | null } => {
    if (!explicit) {
      need(pos, 8);
      return { start: pos + 8, length: view.getUint32(pos + 4, true), vr: null };
    }
    need(pos, 8);
    const vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
    if (LONG_VR.has(vr)) {
      need(pos, 12);
      return { start: pos + 12, length: view.getUint32(pos + 8, true), vr };
    }
    return { start: pos + 8, length: view.getUint16(pos + 6, true), vr };
  };

  /** The items of a sub-record, each walked in turn. Returns the position after it. */
  const items = (pos: number, end: number, explicit: boolean): number => {
    while (pos < end && !reachedPicture) {
      const tag = tagAt(pos);
      need(pos, 8);
      const length = view.getUint32(pos + 4, true);
      if (tag === SEQUENCE_END) return pos + 8;
      if (tag !== ITEM) refuse("This DICOM file has a layout that cannot be checked.");
      pos = length === UNDEFINED ? elements(pos + 8, size, explicit) : (elements(pos + 8, pos + 8 + length, explicit), pos + 8 + length);
    }
    return pos;
  };

  /** Elements from pos to end, blanking the identifying ones. Returns the position after the last. */
  const elements = (pos: number, end: number, explicit: boolean): number => {
    while (pos < end && !reachedPicture) {
      if (++steps > 200_000) refuse("This DICOM file is too unusual to check.");
      const tag = tagAt(pos);
      if (tag === ITEM_END || tag === SEQUENCE_END) return pos + 8;
      if (tag === PIXEL_DATA) {
        reachedPicture = true;
        return pos;
      }
      const { start, length, vr } = header(pos, explicit);
      if (length === UNDEFINED) {
        pos = items(start, size, explicit);
        continue;
      }
      need(start, length);
      if (vr === "SQ") {
        items(start, start + length, explicit);
      } else if (IDENTIFYING[tag] && length > 0) {
        if (bytes.subarray(start, start + length).some((b) => b !== 0x20 && b !== 0)) removed.add(IDENTIFYING[tag]);
        bytes.fill(0x20, start, start + length);
      }
      pos = start + length;
    }
    return pos;
  };

  // The file's own preface (group 0002) is always in the explicit format and says how the rest is written.
  let pos = 132;
  let syntax = "";
  while (pos + 8 <= size && view.getUint16(pos, true) === 0x0002) {
    const { start, length } = header(pos, true);
    if (length === UNDEFINED) refuse("This DICOM file has a layout that cannot be checked.");
    need(start, length);
    if (tagAt(pos) === 0x00020010) syntax = text(start, length);
    pos = start + length;
  }
  if (UNREADABLE.has(syntax)) refuse("This DICOM file is stored in a form that cannot be checked here.");
  // A file that does not say is in the default format, which is the implicit one.
  elements(pos, size, syntax !== IMPLICIT && syntax !== "");
  if (!reachedPicture) refuse("This DICOM file has no picture in it.");
  return { bytes, removed: [...removed] };
}
