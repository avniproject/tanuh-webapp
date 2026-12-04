import axios from "axios";
import { http } from "@/auth/httpClient";
import { cleanDicom } from "@/breast/dicomClean";

// PE-317: files a clinician attaches (mammogram DICOM, reports) go straight to the storage bucket,
// the way the mobile app sends photos (avni-client MediaQueueService): ask Avni for a one-time
// upload link for a file name, PUT the file to it, and keep the link without its query string as
// the answer. Nothing passes through the Avni server, so its upload size limit does not apply.
//
// The bucket must allow PUT from this app's address (CORS); without it the browser refuses the
// PUT before it leaves.

export const MAX_UPLOAD_BYTES = 100 * 1000 * 1000;

/** What a drop zone takes: mammogram DICOM, ultrasound pictures (DICOM or an ordinary image), or a report. */
export type UploadKind = "dicom" | "scan" | "document";
const EXTENSIONS: Record<UploadKind, readonly string[]> = {
  dicom: ["dcm"],
  scan: ["dcm", "jpg", "jpeg", "png"],
  document: ["pdf", "jpg", "jpeg", "png"],
};
const REFUSAL: Record<UploadKind, string> = {
  dicom: "Only DICOM (.dcm) files can be added here.",
  scan: "Only DICOM (.dcm), JPG or PNG files can be added here.",
  document: "Only PDF, JPG or PNG files can be added here.",
};
/** The line a drop zone shows about what it takes. */
export const UPLOAD_HINT: Record<UploadKind, string> = {
  dicom: "DICOM files · max 100 MB per file",
  scan: "DICOM or image files · max 100 MB per file",
  document: "PDF or image · max 100 MB per file",
};

/**
 * The site's switch for uploads (PE-317): set VITE_BREAST_UPLOADS_ENABLED=false at build time and
 * every file question disappears, the rest of each form working as before.
 */
export const uploadsEnabled = (flag: string | undefined = import.meta.env.VITE_BREAST_UPLOADS_ENABLED): boolean =>
  String(flag ?? "").trim().toLowerCase() !== "false";

export function extensionOf(fileName: string): string | null {
  const match = fileName.match(/\.([A-Za-z0-9]+)$/);
  return match ? match[1].toLowerCase() : null;
}

/** Why a chosen file cannot be uploaded to a zone of this kind, or null when it can. */
export function uploadRefusal(file: { name: string; size: number }, kind: UploadKind): string | null {
  const ext = extensionOf(file.name);
  if (!ext || !EXTENSIONS[kind].includes(ext)) return REFUSAL[kind];
  if (file.size > MAX_UPLOAD_BYTES) return "This file is larger than 100 MB.";
  if (file.size === 0) return "This file is empty.";
  return null;
}

/**
 * The name the file is stored under: a fresh id and the extension only. The name the file had on
 * the clinician's computer is never sent, because it can carry the woman's name or hospital number.
 */
export function storedFileName(originalName: string, id: string = crypto.randomUUID()): string {
  return `${id}.${extensionOf(originalName) ?? "bin"}`;
}

// The server signs the link with the content type Java guesses from the file name
// (StorageService.generateMediaUploadUrl, URLConnection.guessContentTypeFromName), and S3 refuses
// a PUT whose Content-Type differs from the signed one. These are the types Java's table is
// expected to give for the extensions accepted above, with none for .dcm. Not yet proven against a
// running server: the first real upload on UAT settles each row (PE-317 plan, "Prove first").
const SIGNED_CONTENT_TYPE: Record<string, string | null> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  dcm: null,
};

/** The stored answer for an uploaded file: its upload link with the signature cut off. */
export const storedUrl = (uploadUrl: string): string => uploadUrl.split("?")[0];

export interface Uploaded {
  /** The stored link: the answer kept on the form. */
  link: string;
  /** For a DICOM file, the kinds of identifying detail found in its header and blanked before it was sent. */
  removed: string[];
}

/**
 * Sends one file to storage. A DICOM file is first cleaned here in the browser (dicomClean.ts): the
 * woman's name and the other identifying header fields are blanked, and that copy is what leaves
 * the computer. One that cannot be read is refused (DicomRefused) and nothing is sent.
 */
export async function uploadFile(file: File, onProgress?: (fraction: number) => void): Promise<Uploaded> {
  const name = storedFileName(file.name);
  let body: Blob = file;
  let removed: string[] = [];
  if (extensionOf(file.name) === "dcm") {
    const cleaned = cleanDicom(await file.arrayBuffer());
    body = new Blob([cleaned.bytes as Uint8Array<ArrayBuffer>]);
    removed = cleaned.removed;
  }
  const { data: uploadUrl } = await http.get<string>(`/media/uploadUrl/${encodeURIComponent(name)}`, {
    responseType: "text",
  });
  const contentType = SIGNED_CONTENT_TYPE[extensionOf(name) ?? ""] ?? null;
  // A bare axios call: the shared client would send the Avni sign-in header and cookies to S3.
  await axios.put(uploadUrl, body, {
    // An empty type stops the browser adding the file's own, which the signature would not match.
    headers: { "Content-Type": contentType ?? "" },
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(e.loaded / e.total);
    },
  });
  return { link: storedUrl(uploadUrl), removed };
}
