import { describe, expect, it } from "vitest";

const sources = import.meta.glob<string>("./**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const IMPORT = /^(?:import|export)\s+(?!type\b)(?:([^"';]*?)\s+from\s+)?["']([^"']+)["']/gm;

/** The file of this app that an import names, or null for a package. */
function fileOf(name: string, from: string): string | null {
  if (!/^(@\/|\.)/.test(name)) return null;
  const parts = name.startsWith("@/") ? [] : from.split("/").slice(1, -1);
  for (const part of name.replace(/^@\//, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const path = `./${parts.join("/")}`;
  return ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path + end).find((p) => p in sources) ?? null;
}

/** How a file comes along with another: each import on the way, or null. Pages loaded when they are opened, and types, bring nothing. */
function wayTo(target: string, from: string, seen = new Set<string>()): string[] | null {
  if (from === target) return [from];
  if (seen.has(from)) return null;
  seen.add(from);
  for (const [, names, module] of sources[from].matchAll(IMPORT)) {
    const typesOnly = !!names && /^\{\s*(type\s+[^,]+,?\s*)+\}$/.test(names.trim());
    const next = typesOnly ? null : fileOf(module, from);
    const way = next && wayTo(target, next, seen);
    if (way) return [from, ...way];
  }
  return null;
}

// 23 Dec 2026: signing out asks about breast forms, and through that the sign-in page of every user, oral and Data
// Quality included, had come to download the libraries that run the breast forms' rules: 2.5 MB in place of 1.0.
describe("what every user downloads before the first page shows", () => {
  const RULE_LIBRARIES = "./forms/engine/avniLibs.ts";

  it("leaves out the libraries that run the breast forms", () => {
    expect(wayTo(RULE_LIBRARIES, "./main.tsx")).toBeNull();
  });

  it("is followed as the browser follows it: to the sign-out question, and from the case page to the libraries", () => {
    expect(wayTo("./auth/unsentWork.ts", "./main.tsx")).toContain("./auth/AuthProvider.tsx");
    expect(wayTo(RULE_LIBRARIES, "./pages/BreastWomanPage.tsx")).not.toBeNull();
  });
});
