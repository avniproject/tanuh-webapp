import axios from "axios";
import { http } from "@/auth/httpClient";
import { DicomRefused, cleanDicom } from "@/breast/dicomClean";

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
 * the clinician's computer is never sent, because it can carry the patient's name or hospital number.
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

/** A DICOM file added to a zone for reports: it belongs under a mammogram or ultrasound question. */
export class WrongZone extends Error {}
/** The upload made no progress for too long and was stopped. */
export class UploadStalled extends Error {}
/** The person cancelled the upload. */
export class UploadCancelled extends Error {}
/** The server would not give an upload link, or storage would not take the file. */
export class UploadRefused extends Error {
  constructor(
    readonly step: "link" | "storage",
    readonly status: number,
  ) {
    super(`${step} refused: ${status}`);
  }
}

export interface UploadOptions {
  /** The zone the file was added to: it decides whether DICOM is accepted. */
  kind: UploadKind;
  onProgress?: (fraction: number) => void;
  /** Aborted when the person cancels the upload. */
  signal?: AbortSignal;
  /** An upload with no progress for this long is stopped (UploadStalled). */
  stallMs?: number;
}

/** No progress for a minute: a stalled line, not a slow one, at the sizes this app takes. */
export const STALL_MS = 60_000;

/** Whether a file's bytes are DICOM: the marker "DICM" after the 128-byte lead-in, whatever the file is called. */
async function isDicom(file: Blob): Promise<boolean> {
  if (file.size < 132) return false;
  const head = new Uint8Array(await file.slice(128, 132).arrayBuffer());
  return String.fromCharCode(...head) === "DICM";
}

/**
 * Sends one file to storage. A DICOM file, recognised by its content rather than its name, is first
 * cleaned here in the browser (dicomClean.ts), and that copy is what leaves the computer; it is stored
 * as .dcm. One that cannot be read is refused (DicomRefused) and nothing is sent. A DICOM file added
 * to a report zone is refused (WrongZone).
 */
export async function uploadFile(file: File, options: UploadOptions): Promise<Uploaded> {
  const { kind, onProgress, signal, stallMs = STALL_MS } = options;
  const dicom = await isDicom(file);
  if (dicom && kind === "document") throw new WrongZone();
  if (!dicom && extensionOf(file.name) === "dcm") throw new DicomRefused("This is not a DICOM file.");
  const name = storedFileName(dicom ? "file.dcm" : file.name);
  let body: Blob = file;
  let removed: string[] = [];
  if (dicom) {
    const cleaned = cleanDicom(await file.arrayBuffer());
    body = new Blob([cleaned.bytes as Uint8Array<ArrayBuffer>]);
    removed = cleaned.removed;
  }

  // One controller for the person's cancel and the stall watch; progress resets the watch.
  const controller = new AbortController();
  let stalled = false;
  let watch: ReturnType<typeof setTimeout> | undefined;
  const rewatch = () => {
    clearTimeout(watch);
    watch = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, stallMs);
  };
  const onCancel = () => controller.abort();
  signal?.addEventListener("abort", onCancel);
  if (signal?.aborted) controller.abort();
  rewatch();
  /** A cancel or a stall stops the next step before it starts, not only the one in flight. */
  const stopIfAborted = () => {
    if (controller.signal.aborted) throw stalled ? new UploadStalled() : new UploadCancelled();
  };
  try {
    stopIfAborted();
    let uploadUrl: string;
    try {
      ({ data: uploadUrl } = await http.get<string>(`/media/uploadUrl/${encodeURIComponent(name)}`, {
        responseType: "text",
        signal: controller.signal,
      }));
    } catch (err) {
      throw refusedOr(err, "link");
    }
    stopIfAborted();
    const contentType = SIGNED_CONTENT_TYPE[extensionOf(name) ?? ""] ?? null;
    rewatch();
    try {
      // A bare axios call: the shared client would send the Avni sign-in header and cookies to S3.
      await axios.put(uploadUrl, body, {
        // An empty type stops the browser adding the file's own, which the signature would not match.
        headers: { "Content-Type": contentType ?? "" },
        signal: controller.signal,
        onUploadProgress: (e) => {
          rewatch();
          if (onProgress && e.total) onProgress(e.loaded / e.total);
        },
      });
    } catch (err) {
      throw refusedOr(err, "storage");
    }
    return { link: storedUrl(uploadUrl), removed };
  } catch (err) {
    if (controller.signal.aborted) throw stalled ? new UploadStalled() : new UploadCancelled();
    throw err;
  } finally {
    clearTimeout(watch);
    signal?.removeEventListener("abort", onCancel);
  }
}

/** A refusal with a status becomes UploadRefused; anything else (no connection, cancelled) is passed on. */
function refusedOr(err: unknown, step: "link" | "storage"): unknown {
  const status = axios.isAxiosError(err) ? err.response?.status : undefined;
  return status ? new UploadRefused(step, status) : err;
}

/**
 * What the screen says about a failed upload: what happened and what to do. Null for a cancel, which
 * the person did themselves.
 */
export function uploadErrorMessage(err: unknown): string | null {
  if (err instanceof UploadCancelled) return null;
  if (err instanceof WrongZone) return "This is a DICOM image. Add it under a mammogram or ultrasound question.";
  if (err instanceof DicomRefused) return `${err.message} It was not uploaded, because it could not be checked for the patient's details.`;
  if (err instanceof UploadStalled) return "The upload stopped making progress and was cancelled. Add the file again.";
  if (err instanceof UploadRefused) {
    return err.step === "link"
      ? `The server did not accept the upload (error ${err.status}). Add the file again; if it fails again, report it.`
      : `Storage did not accept the file (error ${err.status}). Add the file again; if it fails again, report it.`;
  }
  if (axios.isAxiosError(err) && !err.response) return "The file could not be sent: there is no connection. Check the connection and add the file again.";
  return "The file could not be uploaded. Add it again; if it fails again, report it.";
}

/** What the viewer says when an image cannot be opened: why, and that the file can still be downloaded. */
export function openErrorMessage(err: unknown): string {
  if (err instanceof DicomRefused) return err.message;
  if (axios.isAxiosError(err) && err.response) {
    return `Storage did not return the file (error ${err.response.status}). Download the file instead; if that fails too, report it.`;
  }
  if (axios.isAxiosError(err)) return "The image could not be fetched. Check the connection, or download the file instead.";
  return "The image could not be opened here. Download the file to open it in a DICOM viewer.";
}
