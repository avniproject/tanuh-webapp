// PE-317: a mammogram file names the woman inside it. A DICOM file carries her name, her hospital
// number, the hospital and the staff in its header, whatever the file itself is called, and the
// sample record the imaging team sent on 4 Dec 2026 had all of them filled in. So before a DICOM
// file leaves the computer, the header is read here, in the browser, and those fields are blanked.
// The picture is not touched. A file whose header cannot be read is not uploaded at all.
//
// What this cannot do: see a name printed into the picture itself, or reach a field tucked inside a
// fixed-length sub-record of an implicit-format file. The line under every upload zone still stands.

import { walkDicom } from "./dicomParse";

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

export { DicomRefused } from "./dicomParse";

export interface CleanedDicom {
  /** The same file with its identifying header fields blanked. */
  bytes: Uint8Array;
  /** What was found filled in and blanked, in words, for the note under the upload zone. */
  removed: string[];
}

/**
 * Blanks the identifying header fields of a DICOM file: each is overwritten with spaces of the same
 * length, so nothing else in the file moves. The bytes handed in are not changed. Throws
 * DicomRefused for anything that is not a DICOM file this can read from start to picture.
 */
export function cleanDicom(input: ArrayBuffer | Uint8Array): CleanedDicom {
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
  const removed = new Set<string>();
  walkDicom(bytes, ({ tag, start, length }) => {
    if (!IDENTIFYING[tag] || length === 0) return;
    if (bytes.subarray(start, start + length).some((b) => b !== 0x20 && b !== 0)) removed.add(IDENTIFYING[tag]);
    bytes.fill(0x20, start, start + length);
  });
  return { bytes, removed: [...removed] };
}
