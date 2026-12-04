import axios from "axios";
import { http } from "@/auth/httpClient";

// PE-317: files a clinician attaches (mammogram DICOM, reports) go straight to the storage bucket,
// the way the mobile app sends photos (avni-client MediaQueueService): ask Avni for a one-time
// upload link for a file name, PUT the file to it, and keep the link without its query string as
// the answer. Nothing passes through the Avni server, so its upload size limit does not apply.
//
// The bucket must allow PUT from this app's address (CORS); without it the browser refuses the
// PUT before it leaves.

export const MAX_UPLOAD_BYTES = 100 * 1000 * 1000;

export type UploadKind = "dicom" | "document";
const EXTENSIONS: Record<UploadKind, readonly string[]> = {
  dicom: ["dcm"],
  document: ["pdf", "jpg", "jpeg", "png"],
};

export function extensionOf(fileName: string): string | null {
  const match = fileName.match(/\.([A-Za-z0-9]+)$/);
  return match ? match[1].toLowerCase() : null;
}

/** Why a chosen file cannot be uploaded to a zone of this kind, or null when it can. */
export function uploadRefusal(file: { name: string; size: number }, kind: UploadKind): string | null {
  const ext = extensionOf(file.name);
  if (!ext || !EXTENSIONS[kind].includes(ext)) {
    return kind === "dicom" ? "Only DICOM (.dcm) files can be added here." : "Only PDF, JPG or PNG files can be added here.";
  }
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

export async function uploadFile(file: File, onProgress?: (fraction: number) => void): Promise<string> {
  const name = storedFileName(file.name);
  const { data: uploadUrl } = await http.get<string>(`/media/uploadUrl/${encodeURIComponent(name)}`, {
    responseType: "text",
  });
  const contentType = SIGNED_CONTENT_TYPE[extensionOf(name) ?? ""] ?? null;
  // A bare axios call: the shared client would send the Avni sign-in header and cookies to S3.
  await axios.put(uploadUrl, file, {
    // An empty type stops the browser adding the file's own, which the signature would not match.
    headers: { "Content-Type": contentType ?? "" },
    onUploadProgress: (e) => {
      if (onProgress && e.total) onProgress(e.loaded / e.total);
    },
  });
  return storedUrl(uploadUrl);
}
