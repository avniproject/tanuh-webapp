import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as tc from "@/constants/tanuhConcepts";
import * as dm from "@/forms/diagnosisMapping";
import * as bc from "@/breast/breastConcepts";
import * as imaging from "@/breast/imaging";
import { buildContract } from "./contract";

const JSON_PATH = fileURLToPath(new URL("../../avni-contract.json", import.meta.url));
const render = (): string => JSON.stringify(buildContract(), null, 2) + "\n";

// Exports that hold no Avni name, or names whose absence on the org is harmless, each with why.
const EXEMPT_EXPORTS: Record<string, string> = {
  "tc.PHOTO_SLOTS": "slot numbers",
  "tc.WORKER_OPINION": "the app's own label for the worker's opinion, derived from the photo rows",
  "tc.OCSHR_FAILED_STATUSES": "text values of OCSHR Model Status, a Text concept",
  "tc.QUEUE_GROUPS": "the queue's group headings on screen",
  "bc.CLINICIAN_FORM_KEYS": "keys of the clinician forms in this app",
  "bc.CLINICIAN_FORMS": "titles and button words on screen",
  "bc.SCREENING_VIEW_SKIP": "hides these concepts when present; a missing one is simply not shown",
  "bc.SCREENING_LEAD_INS": "hides a lead-in question when present; a missing one is simply not shown",
};
// Keys inside an export that hold no Avni name.
const EXEMPT_KEYS = new Set(["uuid", "formUuid", "idCode", "label", "key", "home", "title", "submit"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function strings(value: unknown, path: string, out: { path: string; text: string }[]): void {
  if (typeof value === "string") {
    if (value && !UUID.test(value)) out.push({ path, text: value });
  } else if (Array.isArray(value) || value instanceof Set) {
    [...value].forEach((v, i) => strings(v, `${path}[${i}]`, out));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (!EXEMPT_KEYS.has(k)) strings(v, `${path}.${k}`, out);
    }
  }
}

describe("avni contract", () => {
  it("avni-contract.json is what src/avni/contract.ts builds (npm run contract writes it)", () => {
    if (process.env.UPDATE_AVNI_CONTRACT) writeFileSync(JSON_PATH, render());
    expect(readFileSync(JSON_PATH, "utf8")).toBe(render());
  });

  it("every Avni name an exported constant holds is in the contract, or its export is exempt with a reason", () => {
    const c = buildContract();
    const known = new Set<string>([
      ...c.concepts.flatMap((x) => [x.name, ...(x.legacyNames ?? []), ...(x.answers ?? [])]),
      ...c.encounterTypes.map((e) => e.name),
      ...c.groups.flatMap((g) => g.anyOf),
    ]);
    const modules = { tc, dm, bc, imaging } as Record<string, Record<string, unknown>>;
    const found: { path: string; text: string }[] = [];
    for (const [mod, exports] of Object.entries(modules)) {
      for (const [name, value] of Object.entries(exports)) {
        if (typeof value === "function" || `${mod}.${name}` in EXEMPT_EXPORTS) continue;
        strings(value, `${mod}.${name}`, found);
      }
    }
    const missing = found.filter((s) => !known.has(s.text)).map((s) => `${s.path} = ${JSON.stringify(s.text)}`);
    expect(missing, "add these to src/avni/contract.ts, or exempt their export with a reason").toEqual([]);
  });

  it("a guarded reference names a declared feature, and a coded read of a decision-rule value is list-tolerant", () => {
    const c = buildContract();
    for (const x of c.concepts) if (x.feature) expect(c.features, x.name).toHaveProperty(x.feature);
    // PE-414: rules write "PS Refer for breast care" as ["Yes"]; the list must accept that form.
    expect(c.concepts.find((x) => x.name === bc.BREAST_OBS.refer)?.listTolerant).toBe(true);
  });
});
