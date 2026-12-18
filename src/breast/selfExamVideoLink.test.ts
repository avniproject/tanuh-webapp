import { describe, expect, it } from "vitest";
import { qrModules } from "./selfExamVideoLink";

describe("qrModules", () => {
  const modules = qrModules("https://bc-portal-dev.tanuh.ai/BCD_SBC.mp4");

  it("gives a square code", () => {
    expect(modules.length).toBeGreaterThanOrEqual(21);
    expect(modules.every((row) => row.length === modules.length)).toBe(true);
  });

  it("carries the three corner markers every QR code has", () => {
    // A finder marker is a dark 7 x 7 ring with a dark 3 x 3 centre: its top edge is seven dark squares.
    const n = modules.length;
    const edge = (row: number, from: number) => modules[row].slice(from, from + 7).every(Boolean);
    expect(edge(0, 0)).toBe(true);
    expect(edge(0, n - 7)).toBe(true);
    expect(edge(n - 7, 0)).toBe(true);
    expect(modules[1].slice(1, 6).some(Boolean)).toBe(false); // the ring's white inside
  });

  it("changes with the address", () => {
    expect(JSON.stringify(qrModules("https://example.org/a.mp4"))).not.toBe(JSON.stringify(modules));
  });
});
