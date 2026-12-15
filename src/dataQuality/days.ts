// The arithmetic behind the daily counts charts, kept apart from the components so that it
// can be tested on its own. Nothing here scores: every number is a count DQS's days route
// returned.
//
// `shownCounts` is one bucket's counts kept to one record type, to a set of them, or with one
// left out, and
// `visits` is what the selected visit type counts, which is how the Health Check and the
// worker profile count records. `visitName` is a visit type's label without its explanation
// in brackets. `ruleTitle` is a rule's title, with its visit types when another rule shares
// the title. `latestDay` is the last bucket that is not in the future. `levelOf` is
// the shade step a cell of the week strip is drawn in.

import type { Context, DayCount, RuleInfo, TypeCount } from "./api/types";

export interface Counted {
  // The one record type to count, or null to count every type.
  only?: string | null;
  // A record type not to count when `only` is null.
  leaveOut?: string | null;
  // The record types to count, added up, when `only` is null; it takes the place of
  // `leaveOut`.
  among?: string[] | null;
}

const NONE: TypeCount = { records: 0, failed: 0, unplaced: 0 };

// A bucket's counts of the record type `only` names, or without the records of `leaveOut`, or
// all of them.
export function shownCounts(day: DayCount, { only = null, leaveOut = null, among = null }: Counted = {}): TypeCount {
  if (only) return day.by_type[only] ?? NONE;
  if (among) {
    return among.reduce(
      (sum, key) => {
        const one = day.by_type[key] ?? NONE;
        return { records: sum.records + one.records, failed: sum.failed + one.failed, unplaced: sum.unplaced + one.unplaced };
      },
      { ...NONE },
    );
  }
  const left = leaveOut ? day.by_type[leaveOut] : undefined;
  if (!left) return { records: day.records, failed: day.failed, unplaced: day.unplaced };
  return {
    records: day.records - left.records,
    failed: day.failed - left.failed,
    unplaced: day.unplaced - left.unplaced,
  };
}

// The last bucket up to today, or null when every bucket is still to come.
export function latestDay(days: DayCount[]): DayCount | null {
  const past = days.filter((day) => !day.future);
  return past.length ? past[past.length - 1] : null;
}

// The shade step, 0 to `steps`, of a count against the busiest count shown beside it: 0 only
// for no records, so that a quiet day never looks like an empty one.
export function levelOf(count: number, busiest: number, steps = 4): number {
  if (count <= 0 || busiest <= 0) return 0;
  return Math.max(1, Math.ceil((count / busiest) * steps));
}

// The selected visit type alone, or every visit type when none is selected: the tenant's
// configured visit types, which DQS lists in the context.
export function visits(context: Context, visit: string | null): Counted {
  return visit ? { only: visit } : { among: context.visit_types.map((one) => one.key) };
}

// "Breast cancer screening (Avni Breast Cancer Screening Questionnaire)" is shown as
// "Breast cancer screening".
export function visitName(label: string): string {
  return label.replace(/\s*\(.*\)\s*$/, "");
}

// A rule's title, or its id when it has none. When another of the tenant's rules has the same
// title, such as one check on two visit types, the rule's visit types follow in brackets,
// because the dashboard does not show rule ids and nothing else would tell the two apart. A
// record type that is not one of the context's visit types is named by its key.
export function ruleTitle(
  ruleId: string,
  rules: Record<string, RuleInfo>,
  context: Context,
  title?: string | null,
): string {
  const own = title || rules[ruleId]?.title || ruleId;
  const shared = Object.values(rules).some((other) => other.rule_id !== ruleId && other.title === own);
  const types = rules[ruleId]?.record_types ?? [];
  if (!shared || !types.length) return own;
  const named = types.map((type) => {
    const found = context.visit_types.find((one) => one.key === type);
    return found ? visitName(found.label) : type.replace(/_/g, " ");
  });
  return `${own} (${named.join(", ")})`;
}
