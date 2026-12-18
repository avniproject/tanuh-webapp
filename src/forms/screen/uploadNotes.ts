import type { UploadKind } from "@/api/mediaUpload";

// PE-317: what an upload zone tells the person uploading. Each sentence is what the code does:
// DICOM files are cleaned in the browser (src/breast/dicomClean.ts, following DICOM PS3.15's Basic
// Profile); every other file goes up byte for byte (src/api/mediaUpload.ts). A compressed main image
// is kept byte for byte (dicomParse.ts fragments), so text stored inside it is not removed.

const DICOM =
  "Before upload, the patient's name and identifiers, dates, the hospital, staff and device details, descriptions and the manufacturer's private data are blanked in each DICOM file. Technical identifiers (UIDs) for the study, series, image and device are replaced with new ones; the device's make, model and software version remain. Check that no name or ID is printed on the image itself. Text stored inside a compressed image is not removed.";
const SCAN_PICTURES = "JPG and PNG files are uploaded as they are: remove any name or ID shown on the image before uploading.";
const DOCUMENTS =
  "PDF, JPG and PNG files are uploaded as they are. Upload only files from which the patient's name and hospital ID have been removed.";

/** The note under a zone, by what the zone takes. */
export function zoneNote(kind: UploadKind): string {
  if (kind === "dicom") return DICOM;
  if (kind === "scan") return `${DICOM} ${SCAN_PICTURES}`;
  return DOCUMENTS;
}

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
