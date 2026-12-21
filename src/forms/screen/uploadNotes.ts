import type { UploadKind } from "@/api/mediaUpload";

// PE-317: what an upload zone tells the person uploading. Each sentence is what the code does:
// DICOM files are cleaned in the browser (src/breast/dicomClean.ts, following DICOM PS3.15's Basic
// Profile); every other file goes up byte for byte (src/api/mediaUpload.ts). A compressed main image
// is kept byte for byte (dicomParse.ts fragments), so text stored inside it is not removed.

// Workbook row 28 asked for these to be read at a glance: three short lines at most, each one a line
// of the (i) button's note. Nothing here claims more than the cleaner does; it leaves out some of
// what it also removes (descriptions, private data) and that study and image IDs are replaced.
const DICOM = [
  "Names, IDs, dates and hospital details are removed before upload.",
  "Text on or inside the image itself is not removed.",
  "Check the image for a name or ID before uploading.",
];
const SCAN = [
  "DICOM files: names, IDs, dates and hospital details are removed.",
  "JPG and PNG files are uploaded as they are.",
  "Text on or inside any image is not removed: check before uploading.",
];
const DOCUMENTS = [
  "PDF, JPG and PNG files are uploaded as they are. Upload only files from which the patient's name and hospital ID have been removed.",
];

/** The note for a zone, by what the zone takes, one entry per line. */
export function zoneNote(kind: UploadKind): readonly string[] {
  if (kind === "dicom") return DICOM;
  if (kind === "scan") return SCAN;
  return DOCUMENTS;
}

/**
 * Whether a zone's note is printed under it. The DICOM and ultrasound notes are long and were
 * repeated under every zone of the form, so they sit behind an (i) button by the zone's hint
 * (workbook row 28); a report zone's one line stays where it is.
 */
export const noteInline = (kind: UploadKind): boolean => kind === "document";

/** A file's size in the unit that reads sensibly: a 409-byte report is not "0.0 MB". */
export const sizeText = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`;

const ordinal = (n: number): string => {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
};

/**
 * A failure line under a zone: which of the files added together failed, by its place and size, then
 * what happened and what to do. Never by its name, which can carry the patient's name, and not as
 * "File 2", which is how the uploaded rows are numbered.
 */
export function failureLine(index: number, total: number, size: number, message: string): string {
  return total > 1 ? `The ${ordinal(index + 1)} of the ${total} files added (${sizeText(size)}): ${message}` : message;
}
