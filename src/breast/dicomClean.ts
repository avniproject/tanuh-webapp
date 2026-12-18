// PE-317: a mammogram file names the patient inside it. A DICOM file carries her name, her hospital
// number, dates, the hospital, the staff and the machine in its header, whatever the file itself is
// called, and the sample record the imaging team sent on 4 Dec 2026 had them filled in. So before a
// DICOM file leaves the computer, the header is read here, in the browser, and those fields are
// blanked. The picture is not touched. A file whose header cannot be read is not uploaded at all.
//
// Which fields, following DICOM PS3.15's Basic Profile (deidentifyTags.ts, generated from the
// standard's table, its dictionary and dcmjs's list):
// - every listed field, at any depth, and everything inside a listed sub-record;
// - every private value (the machine maker's own fields), text and numbers alike, and everything
//   inside a private sub-record; the maker's name tags and the group lengths stay;
// - the sending and receiving stations and the private information in the file's preface, the
//   128-byte lead-in, and anything after the picture that cannot be read as fields.
// Text is overwritten with spaces and numbers with zeros, in place, so nothing in the file moves and
// every picture byte stays as it was. Every UID, apart from the standard's own (SOP classes, transfer
// syntaxes), is replaced with a new one of the same length (the profile's action "U"), derived from the
// original so that the files of one study still belong together. Where a file does not state a value's
// type (the implicit format, or a field marked UN), the dictionary's is used.
//
// What this cannot do: see a name printed into the picture itself. The note under every upload zone
// still asks the person uploading to check.

import { REPLACE_UID_TAGS, deidentifyField, standardVr, type DeidentifyCategory } from "./deidentifyTags";
import { DicomRefused, walkDicom, type DicomElement } from "./dicomParse";

export { DicomRefused } from "./dicomParse";

/** What was blanked, in the words the upload zone uses. */
export type RemovedCategory = DeidentifyCategory | "private fields";

export interface CleanedDicom {
  /** The same file with its identifying fields blanked. */
  bytes: Uint8Array;
  /** What was found filled in and blanked, for the note under the upload zone. */
  removed: RemovedCategory[];
}

/** Value types that hold text, and so are blanked with spaces; everything else is blanked with zeros. */
const TEXT_VR = new Set(["AE", "AS", "CS", "DA", "DS", "DT", "IS", "LO", "LT", "PN", "SH", "ST", "TM", "UC", "UR", "UT"]);
const SPACE = 0x20;
const ZERO = 0x00;

const isPrivate = (tag: number) => (tag >>> 16) % 2 === 1;
/** (gggg,0010)–(gggg,00FF) in a private group name the maker whose block follows; they say nothing about her. */
const isPrivateCreator = (tag: number) => isPrivate(tag) && (tag & 0xffff) >= 0x0010 && (tag & 0xffff) <= 0x00ff;
/** (gggg,0000): a group's length. Changing it would break the file; it says nothing about anyone. */
const isGroupLength = (tag: number) => (tag & 0xffff) === 0;

/** The preface fields blanked: the Source, Sending and Receiving stations' titles and network addresses, and Private Information. */
const META: ReadonlyMap<number, RemovedCategory> = new Map<number, RemovedCategory>([
  [0x00020016, "machine"],
  [0x00020017, "machine"],
  [0x00020018, "machine"],
  [0x00020026, "machine"],
  [0x00020027, "machine"],
  [0x00020028, "machine"],
  [0x00020102, "private fields"],
]);

/** A value's type: as the file states it, or as the dictionary gives it where the file does not. */
const valueType = (el: DicomElement): string | null => (el.vr && el.vr !== "UN" ? el.vr : (standardVr(el.tag) ?? null));
const fillFor = (vr: string | null) => (vr && TEXT_VR.has(vr) ? SPACE : ZERO);

/** Why an element is to be blanked and with what, or null to leave it. */
function reason(el: DicomElement): { why: RemovedCategory; fill: number } | null {
  if (isGroupLength(el.tag)) return null;
  const vr = valueType(el);
  if (el.meta) {
    const why = META.get(el.tag);
    return why ? { why, fill: fillFor(vr) } : null;
  }
  if (vr === "UI") return null;
  if (isPrivate(el.tag)) return isPrivateCreator(el.tag) ? null : { why: "private fields", fill: fillFor(vr) };
  const listed = deidentifyField(el.tag);
  if (listed) return { why: listed.category, fill: fillFor(vr ?? listed.vr) };
  // Everything inside a listed or a private sub-record goes, apart from its UIDs.
  for (const tag of el.within) {
    if (isPrivate(tag)) return { why: "private fields", fill: fillFor(vr) };
    const enclosing = deidentifyField(tag);
    if (enclosing) return { why: enclosing.category, fill: fillFor(vr) };
  }
  return null;
}

/** UIDs of the standard itself (SOP classes, transfer syntaxes): they name a kind of thing, not an instance. */
const STANDARD_UID = /^1\.2\.840\.10008\./;
/** A UID to replace: one the profile names (action U), or one in a maker's private field. */
const replacesUid = (tag: number) => REPLACE_UID_TAGS.has(tag) || isPrivate(tag);

/** Digits derived from a text, as many as asked for: the same text always gives the same digits. */
function digitsFrom(seed: string, count: number): string {
  let out = "";
  for (let round = 0; out.length < count; round++) {
    let h1 = 0xdeadbeef ^ round;
    let h2 = 0x41c6ce57 ^ round;
    for (let i = 0; i < seed.length; i++) {
      const c = seed.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    out += (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString().padStart(16, "0");
  }
  return out.slice(0, count);
}

const MAX_128 = (1n << 128n) - 1n;
const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** A number of exactly `digits` digits and no leading zero, no larger than `max`, from `x`. */
function numberOfDigits(x: bigint, digits: number, max: bigint): string {
  const low = digits === 1 ? 0n : pow10(digits - 1);
  const high = pow10(digits) - 1n < max ? pow10(digits) - 1n : max;
  return String(low + (x % (high - low + 1n)));
}

/**
 * A UID of the given length under the root 2.25 (PS3.5 B.2), from 128-bit numbers. Its first part is
 * one 128-bit number, so at most 39 digits and no more than 2^128 - 1; any length left over becomes
 * further parts of at most 39 digits. No part starts with 0, and none is left a single character short.
 */
function uidFromNumbers(numbers: readonly bigint[], length: number): string {
  const next = (i: number): bigint => numbers[i % numbers.length] ^ BigInt(i);
  let left = length - 5;
  // A part takes at most 39 digits, and never leaves one character over: "." alone is no part.
  const take = (n: number): number => (n - Math.min(39, n) === 1 ? Math.min(39, n) - 1 : Math.min(39, n));
  const firstDigits = take(left);
  let uid = `2.25.${numberOfDigits(next(0), firstDigits, MAX_128)}`;
  left -= firstDigits;
  for (let i = 1; left > 0; i++) {
    const digits = take(left - 1);
    uid += `.${numberOfDigits(next(i), digits, pow10(digits) - 1n)}`;
    left -= digits + 1;
  }
  return uid;
}

/**
 * A same-length replacement derived from the UID alone, with no secret: what the clean uses when its
 * caller gives none (tests, the development viewer). Uploads use secretUids. A UID too short to hold
 * "2.25." and a digit is kept.
 */
export function sameLengthUid(uid: string): string {
  if (uid.length < 7) return uid;
  const digits = digitsFrom(uid, 80);
  return uidFromNumbers([BigInt(digits.slice(0, 40)) & MAX_128, BigInt(digits.slice(40)) & MAX_128], uid.length);
}

/**
 * Each UID's replacement, keyed by this browser's secret: the digits of HMAC-SHA-256(secret, UID). The
 * same UID gives the same replacement here, so files of one study still belong together. Without the
 * secret a replacement cannot be rebuilt by guessing the original, and an original with its
 * replacement does not give the secret away. Worked out before the clean, which cannot wait.
 */
export async function secretUids(uids: readonly string[], secret: string): Promise<Map<string, string>> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const out = new Map<string, string>();
  for (const uid of new Set(uids)) {
    if (uid.length < 7) {
      out.set(uid, uid);
      continue;
    }
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(uid)));
    const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
    // The MAC's two 128-bit halves: the first part, and the parts after it (a UID is at most 64 characters).
    out.set(uid, uidFromNumbers([BigInt(`0x${hex.slice(0, 32)}`), BigInt(`0x${hex.slice(32)}`)], uid.length));
  }
  return out;
}

/** One part of a UID value: the padding before it, and the UID itself without padding either side. */
function uidPart(part: string): { lead: number; uid: string } {
  const lead = (part.match(/^[\0 ]*/) ?? [""])[0].length;
  return { lead, uid: part.slice(lead).replace(/[\0 ]+$/, "") };
}

const latin1 = (bytes: Uint8Array, start: number, length: number): string => {
  let text = "";
  for (let i = start; i < start + length; i++) text += String.fromCharCode(bytes[i]);
  return text;
};

/** The UIDs in a value (several are separated by "\\"), read as replaceUids reads them; the standard's own are left out. */
function uidsIn(text: string): string[] {
  return text
    .split("\\")
    .map((part) => uidPart(part).uid)
    .filter((uid) => uid && !STANDARD_UID.test(uid));
}

/** Replaces each UID in a value with its same-length replacement. */
function replaceUids(bytes: Uint8Array, start: number, length: number, replaceUid: (uid: string) => string): void {
  const replaced = latin1(bytes, start, length)
    .split("\\")
    .map((part) => {
      const { lead, uid } = uidPart(part);
      // One under 2.25 is replaced too: a hospital system may have made it, and it can lead back there.
      if (!uid || STANDARD_UID.test(uid)) return part;
      const replacement = replaceUid(uid);
      if (replacement.length !== uid.length) throw new DicomRefused("This DICOM file has a layout that cannot be read.");
      return part.slice(0, lead) + replacement + part.slice(lead + uid.length);
    })
    .join("\\");
  for (let i = 0; i < length; i++) bytes[start + i] = replaced.charCodeAt(i);
}

/** Blanks bytes, and says whether anything other than padding was there. */
function blank(bytes: Uint8Array, start: number, end: number, fill: number): boolean {
  const filled = bytes.subarray(start, end).some((b) => b !== SPACE && b !== ZERO);
  bytes.fill(fill, start, end);
  return filled;
}

/**
 * Blanks the identifying fields of a DICOM file in place (see the top of this file). The bytes handed
 * in are not changed. Throws DicomRefused for anything that is not a DICOM file this can read from
 * start to picture.
 */
/** The UIDs a clean replaces, each once, for secretUids to work out beforehand. */
export function uidsToReplace(input: Uint8Array): string[] {
  const found = new Set<string>();
  walkDicom(input, (el) => {
    if (el.length > 0 && valueType(el) === "UI" && replacesUid(el.tag)) {
      for (const uid of uidsIn(latin1(input, el.start, el.length))) found.add(uid);
    }
  });
  return [...found];
}

export function cleanDicom(
  input: ArrayBuffer | Uint8Array,
  /** Each UID's replacement, from secretUids; without one, replacements carry no secret. */
  options: { replaceUid?: (uid: string) => string } = {},
): CleanedDicom {
  const replaceUid = options.replaceUid ?? sameLengthUid;
  const bytes = input instanceof Uint8Array ? input.slice() : new Uint8Array(input.slice(0));
  // Every change is gathered first and applied only once the whole file has been read, so a change
  // that would touch the image refuses the file instead of damaging it.
  const changes: Array<{ start: number; end: number; apply: () => void }> = [];
  const removed = new Set<RemovedCategory>();
  const layout = walkDicom(bytes, (el) => {
    if (el.length === 0) return;
    const start = el.start;
    const end = el.start + el.length;
    // UIDs: replaced, not blanked, and only those that name one study, series, image or device. The
    // rest (the SOP class, the transfer syntax, a coding scheme) name a kind of thing and are kept.
    if (valueType(el) === "UI") {
      if (replacesUid(el.tag)) changes.push({ start, end, apply: () => replaceUids(bytes, start, el.length, replaceUid) });
      return;
    }
    const r = reason(el);
    if (r) changes.push({ start, end, apply: () => blank(bytes, start, end, r.fill) && removed.add(r.why) });
  });
  for (const c of changes) {
    if (c.start < layout.pixelEnd && c.end > layout.pixelStart) {
      throw new DicomRefused("This DICOM file has a layout that cannot be read.");
    }
  }
  for (const c of changes) c.apply();
  // The 128-byte lead-in is free for any program's use; the standard says to empty it.
  if (blank(bytes, 0, 128, ZERO)) removed.add("private fields");
  if (layout.unreadTail !== null && blank(bytes, layout.unreadTail, bytes.length, ZERO)) removed.add("private fields");
  return { bytes, removed: [...removed] };
}

const ORDER: RemovedCategory[] = ["her details", "dates", "hospital and staff", "machine", "descriptions", "overlays", "private fields"];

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
