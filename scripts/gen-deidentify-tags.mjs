#!/usr/bin/env node
// PE-317: writes src/breast/deidentifyTags.ts, the header fields a DICOM file is cleaned of before
// upload, and the value type of every standard field. Run by hand when the sources should move:
//
//   node scripts/gen-deidentify-tags.mjs
//
// Sources, each pinned:
// - DICOM PS3.15, edition 2026d, Table E.1-1 (Application Level Confidentiality Profile Attributes):
//   every attribute whose Basic Profile action is not "U" (a new UID). This is the standard's own list.
// - DICOM PS3.6, edition 2026d, Tables 6-1 and 7-1: each field's keyword and value type.
// - dcmjs's de-identification list (from RSNA's Clinical Trial Processor) at a pinned commit, added
//   on top of the standard's list.
// The app depends on none of them at run time: only these facts are taken, so the in-place clean-up
// in dicomClean.ts keeps every picture byte as it was.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DICOM_EDITION = "2026d";
const NEMA = `https://dicom.nema.org/medical/dicom/${DICOM_EDITION}/source/docbook`;
const DCMJS_COMMIT = "ff19c2bcf1a795b18e5b320dcc240603f0ecdea6";
const DCMJS = `https://raw.githubusercontent.com/dcmjs-org/dcmjs/${DCMJS_COMMIT}`;
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "breast", "deidentifyTags.ts");

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.text();
}

const [part15, part06, anonymizer, licence] = await Promise.all([
  get(`${NEMA}/part15/part15.xml`),
  get(`${NEMA}/part06/part06.xml`),
  get(`${DCMJS}/src/anonymizer.js`),
  get(`${DCMJS}/License.txt`),
]);

const clean = (s) =>
  s
    .replace(/<[^>]+>/g, "")
    .replace(/&#8203;|​/g, "")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
function tableRows(xml, id) {
  const at = xml.indexOf(`xml:id="${id}"`);
  if (at < 0) throw new Error(`${id} not found`);
  const table = xml.slice(at, xml.indexOf("</table>", at));
  return [...table.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)]
    .map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => clean(c[1])))
    .filter((cells) => cells.length > 0);
}
const tagOf = (text) => {
  const m = text.match(/^\(([0-9A-F]{4}),([0-9A-F]{4})\)$/i);
  return m ? parseInt(m[1] + m[2], 16) : null;
};

// The dictionary: keyword and value type of every standard field. "OB or OW" style types keep the first.
const vrByTag = new Map();
const tagByKeyword = new Map();
for (const id of ["table_6-1", "table_7-1"]) {
  for (const [tagText, , keyword, vrText] of tableRows(part06, id)) {
    const tag = tagOf(tagText ?? "");
    if (tag === null || !keyword) continue;
    const vr = (vrText ?? "").split(/\s+or\s+/)[0].trim();
    if (!/^[A-Z]{2}$/.test(vr)) continue;
    vrByTag.set(tag, vr);
    tagByKeyword.set(keyword, tag);
  }
}

// A plain word for what a field is, so the note under the upload zone can say what was taken out.
function category(name, vr) {
  if (/Patient|^Admi|Ethnic|Occupation|MedicalAlerts|Allergies|Pregnancy|Smoking|LastMenstrual|SpecialNeeds|Military|BranchOfService|CountryOfResidence|RegionOfResidence|Insurance|MedicalRecord|AccessionNumber|IssuerOfAccession|ResponsiblePerson|ResponsibleOrganization|ClinicalTrialSubject|NameToUse|Pronoun|Telecom/.test(name)) {
    return "her details";
  }
  if (["DA", "TM", "DT"].includes(vr) || /(Date|Time|DateTime)$/.test(name)) return "dates";
  if (/Device|Detector|Plate|Station|Gantry|Cassette|Generator|Serial|AETitle|ApplicationEntity|Equipment/.test(name)) return "machine";
  if (/Protocol|Description|Comments|Impressions|Findings|Interpretation|Remarks|ReasonFor|Diagnos|Text|Label|Annotation/.test(name)) {
    return "descriptions";
  }
  if (vr === "PN" || /Institution|Physician|Operator|Performing|Referring|Requesting|Requested|Scheduled|Department|Reviewer|Verifying|Person|Contact|Organization|Author|Observer|Interpreter|Order|Placer|Filler|Consulting|Evaluator|Recipient|Coordinat|Service/.test(name)) {
    return "hospital and staff";
  }
  return "descriptions";
}

// The standard's list.
const fields = new Map(); // tag → { name, vr, category, source }
const masked = []; // { mask, value, name, vr, category }
let standardRows = 0;
let uidRows = 0;
const replaceUids = []; // the rows whose Basic Profile action is "U": UIDs to replace
for (const [name, tagText, , , basic] of tableRows(part15, "table_E.1-1")) {
  if (!name || !tagText || !basic) continue;
  standardRows++;
  if (basic === "U") {
    uidRows++;
    const uidTag = tagOf(tagText);
    if (uidTag !== null) replaceUids.push(uidTag);
    continue;
  }
  const tag = tagOf(tagText);
  if (tag !== null) {
    const vr = vrByTag.get(tag) ?? "UN";
    const keyword = [...tagByKeyword.entries()].find(([, t]) => t === tag)?.[0] ?? name.replace(/\W+/g, "");
    fields.set(tag, { name: keyword, vr, category: category(keyword, vr), source: "PS3.15" });
    continue;
  }
  if (tagText === "(60xx,3000)") masked.push({ mask: 0xff00ffff, value: 0x60003000, name: "OverlayData", vr: "OW", category: "overlays" });
  else if (tagText === "(60xx,4000)") masked.push({ mask: 0xff00ffff, value: 0x60004000, name: "OverlayComments", vr: "LT", category: "overlays" });
  else if (tagText === "(50xx,xxxx)") masked.push({ mask: 0xff000000, value: 0x50000000, name: "CurveData", vr: "OB", category: "overlays" });
  // "(gggg,eeee) where gggg is odd": the private rule in dicomClean.ts.
}

// dcmjs's list on top: every quoted keyword inside `var tagNamesToEmpty = [ … ];`.
const listBlock = anonymizer.match(/var tagNamesToEmpty = \[([\s\S]*?)\];/);
if (!listBlock) throw new Error("tagNamesToEmpty not found in anonymizer.js");
const dcmjsNames = [...listBlock[1].matchAll(/^\s*"([A-Za-z0-9_]+)",?/gm)].map((m) => m[1]);
let dcmjsAdded = 0;
const dcmjsUnresolved = [];
for (const raw of dcmjsNames) {
  const keyword = raw.replace(/^RETIRED_/, "");
  const tag = tagByKeyword.get(keyword);
  if (tag === undefined) {
    if (!/^Overlay/.test(keyword)) dcmjsUnresolved.push(raw); // overlays are matched by group above
    continue;
  }
  const vr = vrByTag.get(tag) ?? "UN";
  if (vr === "UI" || fields.has(tag)) continue;
  fields.set(tag, { name: keyword, vr, category: category(keyword, vr), source: "dcmjs" });
  dcmjsAdded++;
}

const rows = [...fields.entries()].sort((a, b) => a[0] - b[0]);
const hex = (n) => `0x${n.toString(16).padStart(8, "0")}`;
const counts = rows.reduce((acc, [, f]) => ({ ...acc, [f.category]: (acc[f.category] ?? 0) + 1 }), {});
const vrPacked = [...vrByTag.entries()]
  .sort((a, b) => a[0] - b[0])
  .map(([tag, vr]) => tag.toString(16).padStart(8, "0") + vr)
  .join(",");

const out = `// GENERATED by scripts/gen-deidentify-tags.mjs: do not edit by hand.
//
// Sources:
// - DICOM PS3.15 ${DICOM_EDITION}, Table E.1-1 (Application Level Confidentiality Profile Attributes):
//   ${standardRows} rows; every attribute whose Basic Profile action is not "U" is listed here (${standardRows - uidRows} rows,
//   including the overlay and curve groups), and the ${uidRows} UID rows are left to the UID rule.
// - DICOM PS3.6 ${DICOM_EDITION}, Tables 6-1 and 7-1: keyword and value type of ${vrByTag.size} standard fields.
// - dcmjs (https://github.com/dcmjs-org/dcmjs) at commit ${DCMJS_COMMIT}, src/anonymizer.js: ${dcmjsAdded} more
//   fields not in the standard's table. Not found in the dictionary: ${dcmjsUnresolved.join(", ") || "none"}.
// Fields listed: ${rows.length}. By category: ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}.
//
// dcmjs is under the MIT License:
//
${licence
  .trim()
  .split("\n")
  .map((line) => `// ${line}`.trimEnd())
  .join("\n")}

/** What a removed field was, in the words the upload zone uses. */
export type DeidentifyCategory = "her details" | "dates" | "hospital and staff" | "machine" | "descriptions" | "overlays";

export interface DeidentifyField {
  /** The dictionary keyword. */
  name: string;
  /** The value type the dictionary gives it. */
  vr: string;
  category: DeidentifyCategory;
}

/** The fields to blank before upload: tag → keyword, value type and category. */
export const DEIDENTIFY: ReadonlyMap<number, DeidentifyField> = new Map<number, DeidentifyField>([
${rows.map(([tag, f]) => `  [${hex(tag)}, { name: "${f.name}", vr: "${f.vr}", category: "${f.category}" }],`).join("\n")}
]);

/** Fields named by a group pattern rather than one tag: overlays (60xx) and curves (50xx). */
export const DEIDENTIFY_MASKED: ReadonlyArray<DeidentifyField & { mask: number; value: number }> = [
${masked.map((m) => `  { mask: ${hex(m.mask)}, value: ${hex(m.value)}, name: "${m.name}", vr: "${m.vr}", category: "${m.category}" },`).join("\n")}
];

/** A listed field for a tag, by its own tag or by a group pattern. */
export function deidentifyField(tag: number): DeidentifyField | undefined {
  return DEIDENTIFY.get(tag) ?? DEIDENTIFY_MASKED.find((m) => (tag & m.mask) >>> 0 === m.value);
}

// Every standard field's value type, packed as "ggggeeeeVR,…" and unpacked on first use.
const VR_PACKED =
  "${vrPacked}";
let vrByTag: Map<number, string> | null = null;

/** The value type the dictionary gives a standard field, or undefined for a private or unknown one. */
export function standardVr(tag: number): string | undefined {
  if (!vrByTag) {
    vrByTag = new Map();
    for (const entry of VR_PACKED.split(",")) vrByTag.set(parseInt(entry.slice(0, 8), 16), entry.slice(8));
  }
  return vrByTag.get(tag);
}

/** Every standard field whose value is a sub-record (value type SQ). */
export const SEQUENCE_TAGS = { has: (tag: number): boolean => standardVr(tag) === "SQ" };

/** Every standard field holding a UID. These are never blanked: a UID cannot be shortened in place. */
export const UID_TAGS = { has: (tag: number): boolean => standardVr(tag) === "UI" };

/** The UIDs the profile replaces (action "U" in Table E.1-1): those that name one study, series, image or device. */
export const REPLACE_UID_TAGS: ReadonlySet<number> = new Set<number>([
${[...new Set(replaceUids)].sort((a, b) => a - b).map((tag) => `  ${hex(tag)},`).join("\n")}
]);
`;
writeFileSync(OUT, out);
console.log(
  `wrote ${OUT}: ${rows.length} fields (${standardRows - uidRows} from PS3.15 incl. ${masked.length} masked, ${dcmjsAdded} from dcmjs)`,
  counts,
  `${vrByTag.size} dictionary types; dcmjs unresolved: ${dcmjsUnresolved.join(", ") || "none"}`,
);
