import { afterEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/auth/httpClient", () => ({ http: { get: (...args: unknown[]) => get(...args) } }));

import { noteServerDate, resetServerClock, serverNow } from "@/auth/serverClock";
import { readOrgChildren } from "./catchment";
import { listEncounters, listProgramEncounters } from "./encounters";

// 23 Dec 2026: Avni leaves out what changed after the time it is given, and that was taken from the computer. On one more
// than an hour slow a colleague's form of the last hour was not there, and a draft made in its place took its answers off.
describe("the time up to which Avni is asked for changes", () => {
  const HOUR = 3600e3;
  afterEach(resetServerClock);

  it.each([
    ["visits", () => listEncounters({ encounterType: "Breast Cancer Screening" })],
    ["programme visits", () => listProgramEncounters({ encounterType: "Breast Cancer Screening" })],
    ["places", () => readOrgChildren()],
  ])("is an hour ahead of the server's clock for %s, on a computer that is two hours slow", async (_, read) => {
    get.mockReset().mockResolvedValue({ data: { content: [], totalPages: 1 } });
    noteServerDate(new Date(Date.now() + 2 * HOUR).toUTCString());
    await read();
    const [, { params }] = get.mock.calls[0] as [string, { params: { now: string } }];
    expect(Math.round((Date.parse(params.now) - serverNow().getTime()) / 60e3)).toBe(60);
  });
});
