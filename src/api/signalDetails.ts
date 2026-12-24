import { format, isValid, parseISO } from "date-fns";
import {
  AI_VERDICT_GROUP,
  AI_VERDICT_GROUP_CHILD,
  OCSHR_CALL_MADE_CONCEPT,
  OCSHR_ERROR_CODE_CONCEPT,
  OCSHR_ERROR_CONCEPT,
  OCSHR_FAILED_STATUSES,
  OCSHR_PROCESSED_TIME_CONCEPT,
  OCSHR_RESULT_VALUES,
  OCSHR_STATUS_CONCEPT,
  PLACE_OF_REFERRAL_CONCEPT,
  QC_STATUS_CONCEPT,
  QC_STATUS_VALUES,
  VERDICT_VALUES,
  WORKER_OPINION,
  codedAnswerName,
  deriveWorkerOpinion,
  readObs,
} from "@/constants/tanuhConcepts";
import { classify, deriveEdgeVerdict, hasValue, signalsOf } from "./caseSignals";

// Everything the case page's "Screening signals" section shows, read from one screening (PE-250).
export type OcshrState = "scored" | "pending" | "unavailable";
export interface SignalDetails {
  flw: { verdict?: "Suspicious" | "Non-Suspicious"; referralRaised: boolean };
  edge: { verdict?: "Suspicious" | "Non-Suspicious"; flagged?: { suspicious: number; of: number } };
  // highRisk: the scored "High Risk: Yes" row, which the card shows in red.
  ocshr: {
    state: OcshrState;
    resultText: string;
    statusLine: string;
    highRisk: boolean;
  };
  // QC status is QC Fail. The case page says so whatever the send state; the OCSHR status follows Call Made alone
  // (Adam, 15 Dec 2026, PE-375).
  qcFailed: boolean;
  safetySample: boolean; // group is Non-suspicious (the safety draw) and ocshr.state is "scored"
}

function text(v: unknown): string | undefined {
  const s = typeof v === "string" ? v.trim() : "";
  return s === "" ? undefined : s;
}

// A Coded or text value stored as a one-element array reads as its element, as codedAnswerName reads it.
function codedText(v: unknown): string | undefined {
  return text(Array.isArray(v) ? v[0] : v);
}

function processedAt(v: unknown): string | undefined {
  const s = text(v);
  if (!s) return undefined;
  const d = parseISO(s);
  return isValid(d) ? format(d, "dd MMM yyyy, h:mm a") : undefined;
}

function flaggedOf(obs: Record<string, unknown>): { suspicious: number; of: number } | undefined {
  const v = obs[AI_VERDICT_GROUP.name];
  const rows = Array.isArray(v) ? v : v && typeof v === "object" ? [v] : [];
  const verdicts = rows
    .map((r) => (r && typeof r === "object" ? codedAnswerName(readObs(r as Record<string, unknown>, AI_VERDICT_GROUP_CHILD.verdict)) : undefined))
    .filter((x) => x === VERDICT_VALUES.suspicious || x === VERDICT_VALUES.nonSuspicious);
  if (verdicts.length === 0) return undefined;
  return { suspicious: verdicts.filter((x) => x === VERDICT_VALUES.suspicious).length, of: verdicts.length };
}

function ocshrOf(obs: Record<string, unknown>, hasResult: boolean, resultValue?: string): SignalDetails["ocshr"] {
  const status = codedText(readObs(obs, OCSHR_STATUS_CONCEPT))?.toUpperCase();
  const error = codedText(readObs(obs, OCSHR_ERROR_CONCEPT));
  const code = text(readObs(obs, OCSHR_ERROR_CODE_CONCEPT));
  const failed = (OCSHR_FAILED_STATUSES as readonly string[]).includes(status ?? "") || error !== undefined;
  const callMade = codedAnswerName(readObs(obs, OCSHR_CALL_MADE_CONCEPT));

  const row = (state: OcshrState, resultText: string, statusLine: string, highRisk = false): SignalDetails["ocshr"] => ({
    state,
    resultText,
    statusLine,
    highRisk,
  });

  if (failed) {
    const line = `Not scored${error ? `: ${error}` : ""}${code ? ` (${code})` : ""}`;
    return row("unavailable", "Not available", line);
  }
  if (hasResult) {
    const at = processedAt(readObs(obs, OCSHR_PROCESSED_TIME_CONCEPT));
    const yes = resultValue === OCSHR_RESULT_VALUES.highRisk;
    return row("scored", yes ? "High Risk: Yes" : "High Risk: No", at ? `Scored · ${at}` : "Scored", yes);
  }
  if (callMade === "No") return row("unavailable", "Not available", "Not sent to the model");
  if (callMade === "Yes") return row("pending", "Pending", "Sent, not yet scored");
  return row("pending", "Pending", "Not sent yet");
}

function qcFailedOf(obs: Record<string, unknown>): boolean {
  return codedText(readObs(obs, QC_STATUS_CONCEPT))?.toLowerCase() === QC_STATUS_VALUES.fail.toLowerCase();
}

export function signalDetailsOf(screening: { observations?: Record<string, unknown> }): SignalDetails {
  const obs = screening.observations ?? {};
  const signals = signalsOf(screening);
  const opinion = deriveWorkerOpinion(obs);
  const edgeVerdict = deriveEdgeVerdict(obs);
  const flagged = flaggedOf(obs);
  const ocshr = ocshrOf(obs, signals.ocshr !== undefined, signals.ocshr);
  return {
    flw: {
      verdict: opinion === undefined ? undefined : opinion === WORKER_OPINION.suspicious ? "Suspicious" : "Non-Suspicious",
      referralRaised: hasValue(readObs(obs, PLACE_OF_REFERRAL_CONCEPT)),
    },
    edge: { verdict: edgeVerdict, ...(flagged && { flagged }) },
    ocshr,
    qcFailed: qcFailedOf(obs),
    safetySample: ocshr.state === "scored" && classify(signals).group === "Non-suspicious",
  };
}
