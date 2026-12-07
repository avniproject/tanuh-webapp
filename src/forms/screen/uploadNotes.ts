import type { UploadKind } from "@/api/mediaUpload";

// PE-317: what an upload zone tells the person uploading. Each sentence is what the code does:
// DICOM files are cleaned in the browser (src/breast/dicomClean.ts, following DICOM PS3.15's Basic
// Profile); every other file goes up byte for byte (src/api/mediaUpload.ts).

const DICOM =
  "Before upload, the patient's name and identifiers, dates, the hospital, staff and device details, descriptions and the manufacturer's private data are blanked in each DICOM file. Technical identifiers (UIDs) are replaced with new ones; the device's make, model and software version remain. Check that no name or ID is printed on the image itself.";
const SCAN_PICTURES = "JPG and PNG files are uploaded as they are: remove any name or ID shown on the image before uploading.";
const DOCUMENTS =
  "PDF, JPG and PNG files are uploaded as they are. Upload only files from which the patient's name and hospital ID have been removed.";

/** The note under a zone, by what the zone takes. */
export function zoneNote(kind: UploadKind): string {
  if (kind === "dicom") return DICOM;
  if (kind === "scan") return `${DICOM} ${SCAN_PICTURES}`;
  return DOCUMENTS;
}

/** A failure line under a zone: which file of those added together, then what happened and what to do. */
export function failureLine(index: number, total: number, message: string): string {
  return total > 1 ? `File ${index + 1} of ${total}: ${message}` : message;
}
