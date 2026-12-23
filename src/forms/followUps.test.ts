import { describe, expect, it, vi } from "vitest";
import type { EncounterApiResponse } from "@/api/types";
import { bookHighRiskFollowUps, visitsNotBooked, type FollowUp } from "./followUps";

const review = { ID: "r1", "Subject ID": "p1" } as unknown as EncounterApiResponse;
const both = ["referral", "slip"] as const;

describe("bookHighRiskFollowUps", () => {
  it("books both follow-ups on the review and reports nothing when both succeed", async () => {
    const referral = vi.fn().mockResolvedValue(undefined);
    const slip = vi.fn().mockResolvedValue(undefined);

    await expect(bookHighRiskFollowUps(review, "P1ORA001", both, { referral, slip })).resolves.toEqual({ failed: [], problem: null });

    expect(referral).toHaveBeenCalledWith(review);
    expect(slip).toHaveBeenCalledWith(review);
  });

  // Review finding: a failed High Risk Referral returned before the Referral Slip was even attempted.
  it("still books the slip when the referral fails, and says which one failed", async () => {
    const referral = vi.fn().mockRejectedValue(new Error("refused: outside the catchment"));
    const slip = vi.fn().mockResolvedValue(undefined);

    const outcome = await bookHighRiskFollowUps(review, "P1ORA001", both, { referral, slip });

    expect(slip).toHaveBeenCalledWith(review);
    expect(outcome.failed).toEqual(["referral"]);
    expect(outcome.problem).toContain("High Risk Referral");
    expect(outcome.problem).toContain("outside the catchment");
    expect(outcome.problem).not.toContain("Referral Slip failed");
  });

  it("names both when both fail", async () => {
    const outcome = await bookHighRiskFollowUps(review, "P1ORA001", both, {
      referral: vi.fn().mockRejectedValue(new Error("a")),
      slip: vi.fn().mockRejectedValue(new Error("b")),
    });

    expect(outcome.failed).toEqual(["referral", "slip"]);
    expect(outcome.problem).toContain("High Risk Referral");
    expect(outcome.problem).toContain("Referral Slip failed");
  });

  // Found live: the retry checked again for the slip it had just booked, and the server refuses that check to a
  // clinician who cannot view slips, so the retry could never succeed.
  it("tries again only the bookings that failed", async () => {
    const referral = vi.fn().mockResolvedValue(undefined);
    const slip = vi.fn().mockRejectedValue(new Error("Request failed with status code 403"));

    const outcome = await bookHighRiskFollowUps(review, "P1ORA001", ["referral"], { referral, slip });

    expect(referral).toHaveBeenCalledWith(review);
    expect(slip).not.toHaveBeenCalled();
    expect(outcome).toEqual({ failed: [], problem: null });
  });

  // Found in a test on 23 Dec 2026: the case was left before its bookings had failed. Sign out asked once whether the
  // last change was saved, and the next press went through, with a High Risk patient left without a referral visit.
  it("leaves a word for the sign-out about what is not booked, with the case, until it is", async () => {
    const books = vi.fn().mockResolvedValue(undefined);
    const refuses = vi.fn().mockRejectedValue(new Error("refused"));
    const words = async (which: readonly FollowUp[], referral: typeof books, caseId: string | null = "P1ORA001") => {
      await bookHighRiskFollowUps(review, caseId, which, { referral, slip: books });
      return [...visitsNotBooked.values()];
    };

    const said = "Review saved, but scheduling the High Risk Referral visit failed: refused. Please raise it with the field team so the worker is informed.";
    expect(await words(both, refuses)).toEqual([`Case P1ORA001: ${said}`]);
    expect(await words(both, refuses, null)).toEqual([said]);
    expect(await words(["referral"], books)).toEqual([]);
  });
});
