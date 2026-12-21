import { classify, signalsOf } from "@/api/caseSignals";
import { signalDetailsOf } from "@/api/signalDetails";
import type { QueueGroup } from "@/constants/tanuhConcepts";
import type { WaitingFor } from "./holdPill";

export type ListReason = QueueGroup | "OCSHR pending" | "OCSHR not scored";
export type OcshrReason = Extract<ListReason, `OCSHR ${string}`>;

// The Reason pill for a case with no OCSHR result: the hourglass while it is pending, a no-result mark when the model
// will never score it, each with its own test id.
export const OCSHR_REASON_BADGE: Record<OcshrReason, { testId: string; icon: "hourglass" | "no-result" }> = {
  "OCSHR pending": { testId: "ocshr-pending-badge", icon: "hourglass" },
  "OCSHR not scored": { testId: "ocshr-not-scored-badge", icon: "no-result" },
};

// The pending list's Category words for a queue row, and the Status words PE-391 hid. rowReason calls every case with no OCSHR result "OCSHR
// pending"; one the OCSHR model will never score (not sent, or failed scoring) reads "OCSHR not scored" in Reason and
// "No OCSHR result" in Status instead (Adam, 23 Nov). A failed quality check alone is no reason: a screening that
// failed the check is still sent, so it follows the send like any other (Adam, 15 Dec 2026, PE-375). Only the words
// change: sorting, filtering and Review next case still go by rowReason.
export function listReason(
  reason: QueueGroup | "OCSHR pending" | undefined,
  screening: { observations?: Record<string, unknown> } | undefined,
): { reason?: ListReason; waitingFor: WaitingFor } {
  if (reason !== "OCSHR pending") return { reason, waitingFor: "review" };
  const never = screening !== undefined && signalDetailsOf(screening).ocshr.state === "unavailable";
  return never ? { reason: "OCSHR not scored", waitingFor: "no-ocshr" } : { reason, waitingFor: "ocshr" };
}

// PE-391: the case page header's Category, the list's words for the same case (Adam, 18 Dec 2026).
export function caseReason(screening: Parameters<typeof signalsOf>[0]): ListReason | undefined {
  const cls = classify(signalsOf(screening));
  return listReason(cls.ocshrPending ? "OCSHR pending" : cls.group, screening).reason;
}
