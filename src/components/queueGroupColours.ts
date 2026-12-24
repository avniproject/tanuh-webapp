import type { QueueGroup } from "@/constants/tanuhConcepts";

// PE-249's review groups: orange (Adam's choice after his own test, in place of the ticket screen's amber), violet
// and teal, and PE-391's FLW flag + AI flag in pink, clear of the hold pills' red and blue. Shared by the group pills
// and the case page's screening signals, so it lives outside either component file.
export const QUEUE_GROUP_COLOURS: Record<QueueGroup, { ink: string; fill: string }> = {
  "FLW flag + AI flag": { ink: "#9d174d", fill: "#fce7f3" },
  "FLW flag": { ink: "#9a3412", fill: "#ffedd5" },
  "AI flag": { ink: "#5b21b6", fill: "#ede9fe" },
  "Non-suspicious": { ink: "#115e59", fill: "#ccfbf1" },
};

// A group as a test id or data-state: every run of other characters one hyphen, so "FLW flag + AI flag" is
// "flw-flag-ai-flag".
export const queueGroupSlug = (group: QueueGroup): string => group.toLowerCase().replace(/[^a-z0-9]+/g, "-");
