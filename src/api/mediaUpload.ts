import axios from "axios";
import { http } from "@/auth/httpClient";
import { getSignedMediaUrl, evictSignedMediaUrl } from "@/api/media";
import { SignInEnded } from "@/auth/signInEnded";
import { DicomRefused, cleanDicom, secretUids, uidsToReplace } from "@/breast/dicomClean";
import { counted } from "./uploadsGoing";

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
/** What a file is, read from its first bytes, as the extension it is stored under. */
type Content = "dcm" | "jpg" | "png" | "pdf";
const TAKES: Record<UploadKind, readonly Content[]> = {
  dicom: ["dcm"],
  scan: ["dcm", "jpg", "png"],
  document: ["pdf", "jpg", "png"],
};
const REFUSAL: Record<UploadKind, string> = {
  dicom: "This file was not recognised as a DICOM file. Only DICOM files can be added here.",
  scan: "Only DICOM, JPG or PNG files can be added here.",
  document: "Only PDF, JPG or PNG files can be added here.",
};
/** The line a drop zone shows about what it takes. */
export const UPLOAD_HINT: Record<UploadKind, string> = {
  dicom: "DICOM files · max 100 MB per file",
  scan: "DICOM, JPG or PNG · max 100 MB per file",
  document: "PDF, JPG or PNG · max 100 MB per file",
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

/**
 * Why a chosen file cannot be uploaded at all, judged before it is read: its size. What the file is
 * gets decided from its content when it is sent (uploadFile), whatever it is called: a DICOM file
 * from a machine is often named "IM000001" or after its UID.
 */
export function uploadRefusal(file: { name: string; size: number }): string | null {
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
/** A file whose content is not what its zone takes. */
export class WrongType extends Error {
  constructor(readonly kind: UploadKind) {
    super(REFUSAL[kind]);
  }
}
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
  /** Aborted when the person cancels the upload, or its form leaves the screen. */
  signal?: AbortSignal;
  /** An upload with no progress for this long is stopped (UploadStalled). */
  stallMs?: number;
}

/** No progress for a minute: a stalled line, not a slow one, at the sizes this app takes. */
export const STALL_MS = 60_000;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * What a file is, from its first bytes, whatever it is called: DICOM ("DICM" after the 128-byte
 * lead-in), JPG, PNG or PDF ("%PDF-" at the start, after any spaces). Null for anything else,
 * DICOM written without its lead-in included: it cannot be recognised, so it cannot be cleaned.
 */
async function contentOf(file: Blob): Promise<Content | null> {
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  if (head.length >= 132 && String.fromCharCode(...head.subarray(128, 132)) === "DICM") return "dcm";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (PNG_SIGNATURE.every((b, i) => head[i] === b)) return "png";
  if (/^(?:\xef\xbb\xbf)?\s*%PDF-/.test(String.fromCharCode(...head))) return "pdf";
  return null;
}

/** This browser's secret for replacement UIDs (dicomClean.ts secretUids): made once, kept in local storage. */
const UID_SECRET_KEY = "tanuh.dicomUidSecret";
let sessionSecret: string | null = null;
export function uidSecret(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage,
): string {
  try {
    const kept = storage?.getItem(UID_SECRET_KEY);
    if (kept) return kept;
  } catch {
    // storage blocked: the session's secret below
  }
  const fresh = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  try {
    if (storage) {
      storage.setItem(UID_SECRET_KEY, fresh);
      return fresh;
    }
  } catch {
    // storage blocked: the session's secret below
  }
  sessionSecret ??= fresh;
  return sessionSecret;
}

/**
 * Sends one file to storage. What the file is comes from its content, not its name, and it is stored
 * under the extension of what it is. A DICOM file is first cleaned here in the browser (dicomClean.ts),
 * and that copy is what leaves the computer. One that cannot be read is refused (DicomRefused), a
 * DICOM file in a report zone too (WrongZone), and anything the zone does not take (WrongType):
 * nothing is sent for any of them.
 */
export const uploadFile = (file: File, options: UploadOptions): Promise<Uploaded> => counted(() => send(file, options));

async function send(file: File, options: UploadOptions): Promise<Uploaded> {
  const { kind, onProgress, signal, stallMs = STALL_MS } = options;
  const content = await contentOf(file);
  if (content === "dcm" && kind === "document") throw new WrongZone();
  if (!content || !TAKES[kind].includes(content)) throw new WrongType(kind);
  const name = storedFileName(`file.${content}`);
  let body: Blob = file;
  let removed: string[] = [];
  if (content === "dcm") {
    const original = new Uint8Array(await file.arrayBuffer());
    const replacements = await secretUids(uidsToReplace(original), uidSecret());
    const cleaned = cleanDicom(original, {
      replaceUid: (uid) => {
        const replacement = replacements.get(uid);
        // Every UID the clean meets was listed beforehand; one that was not is never sent unkeyed.
        if (!replacement) throw new DicomRefused("This DICOM file has a layout that cannot be read.");
        return replacement;
      },
    });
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

/** A refusal with a status becomes UploadRefused; anything else (no answer, cancelled) is passed on. */
function refusedOr(err: unknown, step: "link" | "storage"): unknown {
  // Ended before anything was sent: told as the server's 401 would be.
  if (err instanceof SignInEnded) return new UploadRefused(step, 401);
  const status = axios.isAxiosError(err) ? err.response?.status : undefined;
  return status ? new UploadRefused(step, status) : err;
}

/**
 * What the screen says about a failed upload: what happened and what to do. Null for a cancel, which
 * the person did themselves.
 */
export function uploadErrorMessage(err: unknown): string | null {
  if (err instanceof UploadCancelled) return null;
  if (err instanceof WrongZone) {
    return "This is a DICOM file. DICOM images go under a mammogram or ultrasound question; add a report as a PDF, JPG or PNG.";
  }
  if (err instanceof WrongType) return err.message;
  if (err instanceof DicomRefused) {
    return err.headerRead
      ? `${err.message} It was not uploaded.`
      : `${err.message} It was not uploaded, because it could not be checked for the patient's details.`;
  }
  if (err instanceof UploadStalled) return "The upload stopped making progress and was cancelled. Add the file again.";
  if (err instanceof UploadRefused && err.step === "link" && err.status === 401) {
    // The header's Sign out deletes forms not yet saved; a reload goes to the sign-in form and keeps them.
    return "Your sign-in has ended. Reload this page and sign in again, then add the file again. Do not use Sign out: it deletes forms not yet saved.";
  }
  if (err instanceof UploadRefused) {
    return err.step === "link"
      ? `The server did not accept the upload (error ${err.status}). Add the file again; if it fails again, report it.`
      : `Storage did not accept the file (error ${err.status}). Add the file again; if it fails again, report it.`;
  }
  // No answer at all: a lost connection, or storage refusing this site's address (CORS), which looks the same here.
  if (axios.isAxiosError(err) && !err.response) {
    return "The file could not be sent. Check the connection and add the file again; if it fails again while other pages still load, report it.";
  }
  return "The file could not be uploaded. Add it again; if it fails again, report it.";
}

/** Fetching a stored file failed: at the server's signing of its link, or at storage. Status null: no answer. */
export class FetchFailed extends Error {
  constructor(
    readonly step: "link" | "storage",
    readonly status: number | null,
  ) {
    super(`${step} failed: ${status ?? "no answer"}`);
  }
}

const fetchFailed = (err: unknown, step: "link" | "storage"): FetchFailed =>
  err instanceof SignInEnded ? new FetchFailed(step, 401) : new FetchFailed(step, axios.isAxiosError(err) ? (err.response?.status ?? null) : null);

/**
 * A stored file's bytes, through a link signed afresh, fetched without the Avni sign-in header, which
 * storage would refuse. Fails with FetchFailed, saying which of the two steps failed.
 */
export async function fetchStoredFile(link: string): Promise<ArrayBuffer> {
  evictSignedMediaUrl(link);
  let signed: string;
  try {
    signed = await getSignedMediaUrl(link);
  } catch (err) {
    throw fetchFailed(err, "link");
  }
  try {
    return (await axios.get<ArrayBuffer>(signed, { responseType: "arraybuffer" })).data;
  } catch (err) {
    throw fetchFailed(err, "storage");
  }
}

/** What the viewer says when an image cannot be opened: why, and what to do instead. */
export function openErrorMessage(err: unknown): string {
  if (err instanceof DicomRefused) return err.message;
  if (err instanceof FetchFailed && err.step === "link") {
    if (err.status === 401) {
      return "Your sign-in has ended. Reload this page and sign in again to open the image. Do not use Sign out: it deletes forms not yet saved.";
    }
    return err.status
      ? `The server would not give access to the file (error ${err.status}). Try again; if it fails again, report it.`
      : "The server could not be reached. Check the connection and try again.";
  }
  if (err instanceof FetchFailed) {
    return err.status
      ? `Storage did not return the file (error ${err.status}). Download the file instead; if that fails too, report it.`
      : "The image could not be fetched. Check the connection, or download the file instead.";
  }
  return "The image could not be opened here. Download the file to open it in a DICOM viewer.";
}
