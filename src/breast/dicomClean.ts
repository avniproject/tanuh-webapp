// PE-317: a mammogram file names the woman inside it. A DICOM file carries her name, her hospital
// number, dates, the hospital, the staff and the machine in its header, whatever the file itself is
// called, and the sample record the imaging team sent on 4 Dec 2026 had them filled in. So before a
// DICOM file leaves the computer, the header is read here, in the browser, and those fields are
// blanked. The picture is not touched. A file whose header cannot be read is not uploaded at all.
//
// Which fields: the standard de-identification list as dcmjs keeps it (deidentifyTags.ts, generated
// from dcmjs at a pinned commit), everything inside a listed sub-record, and the text in the machine
// maker's private fields. Each value is overwritten in place with spaces of the same length, so
// nothing else in the file moves and every picture byte stays as it was. UIDs are left: one cannot be
// shortened in place.
//
// What this cannot do: see a name printed into the picture itself. The line under every upload zone
// still asks the person uploading to check.

import { DEIDENTIFY, UID_TAGS, type DeidentifyCategory } from "./deidentifyTags";
import { walkDicom, type DicomElement } from "./dicomParse";

export { DicomRefused } from "./dicomParse";

/** What was blanked, in the words the upload zone uses. */
export type RemovedCategory = DeidentifyCategory | "private fields";

export interface CleanedDicom {
  /** The same file with its identifying header fields blanked. */
  bytes: Uint8Array;
  /** What was found filled in and blanked, for the note under the upload zone. */
  removed: RemovedCategory[];
}

/** Value types that hold text, and so can be blanked with spaces without breaking the file. */
const TEXT_VR = new Set(["AE", "AS", "CS", "DA", "DS", "DT", "IS", "LO", "LT", "PN", "SH", "ST", "TM", "UC", "UR", "UT"]);

const isPrivate = (tag: number) => (tag >>> 16) % 2 === 1;
/** (gggg,0010)–(gggg,00FF) in a private group name the maker whose block follows; they say nothing about her. */
const isPrivateCreator = (tag: number) => isPrivate(tag) && (tag & 0xffff) >= 0x0010 && (tag & 0xffff) <= 0x00ff;

/** Printable text, with the padding DICOM adds: how a text value looks in a file that does not state value types. */
function looksLikeText(bytes: Uint8Array, start: number, length: number): boolean {
  for (let i = start; i < start + length; i++) {
    const b = bytes[i];
    if (b !== 0 && (b < 0x20 || b > 0x7e)) return false;
  }
  return true;
}

/**
 * Whether an element is text that may be blanked. A file in the explicit format states each value's
 * type; in the implicit format a listed field's type comes from the dictionary, and anything else is
 * blanked only if it reads as printable text and is not a UID.
 */
function isText(el: DicomElement, bytes: Uint8Array): boolean {
  if (UID_TAGS.has(el.tag)) return false;
  if (el.vr) return TEXT_VR.has(el.vr);
  const listed = DEIDENTIFY.get(el.tag);
  if (listed) return TEXT_VR.has(listed.vr);
  return looksLikeText(bytes, el.start, el.length);
}

/** Why an element is to be blanked, or null to leave it. */
function reason(el: DicomElement, bytes: Uint8Array): RemovedCategory | null {
  const listed = DEIDENTIFY.get(el.tag);
  if (listed) return isText(el, bytes) ? listed.category : null;
  // Everything inside a listed sub-record goes, apart from its UIDs.
  const enclosing = el.within.map((t) => DEIDENTIFY.get(t)).find((x) => !!x);
  if (enclosing) return isText(el, bytes) ? enclosing.category : null;
  if (isPrivate(el.tag) && !isPrivateCreator(el.tag)) return isText(el, bytes) ? "private fields" : null;
  return null;
}

/**
 * Blanks the identifying header fields of a DICOM file: each is overwritten with spaces of the same
 * length, so nothing else in the file moves. The bytes handed in are not changed. Throws
 * DicomRefused for anything that is not a DICOM file this can read from start to picture.
 */
export function cleanDicom(input: ArrayBuffer | Uint8Array): CleanedDicom {
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
  const removed = new Set<RemovedCategory>();
  walkDicom(bytes, (el) => {
    if (el.length === 0) return;
    const why = reason(el, bytes);
    if (!why) return;
    if (bytes.subarray(el.start, el.start + el.length).some((b) => b !== 0x20 && b !== 0)) removed.add(why);
    bytes.fill(0x20, el.start, el.start + el.length);
  });
  return { bytes, removed: [...removed] };
}

const ORDER: RemovedCategory[] = ["her details", "dates", "hospital and staff", "machine", "descriptions", "private fields"];

/** What was taken out of a file, as the note under the upload zone says it: "her details, dates and machine". */
export function describeRemoved(removed: readonly string[]): string | null {
  const present = ORDER.filter((c) => removed.includes(c));
  if (!present.length) return null;
  if (present.length === 1) return present[0];
  const last = present[present.length - 1];
  // "hospital and staff and machine" reads as one thing; a comma keeps them apart.
  const joiner = present.some((c) => c.includes(" and ")) ? ", and " : " and ";
  return `${present.slice(0, -1).join(", ")}${joiner}${last}`;
}
