import {
  IN_REVIEW_BY_CONCEPT,
  QUEUE_GROUPS,
  REVIEWED_ORAL_SCREENING_CONCEPT,
  readObs,
  type QueueGroup,
} from "@/constants/tanuhConcepts";
import { format, isSameDay } from "date-fns";
import { classify, isReady, signalsOf } from "./caseSignals";
import type { CachedEncounter } from "./encounters";
import type { TakeResult } from "./caseHold";
import { queueRowDate, queueRowKey, rowHoldStatus, rowReason, type QueueRow } from "./queueRows";

export type GroupCounts = Record<QueueGroup, number>;

const zeroCounts = (): GroupCounts => Object.fromEntries(QUEUE_GROUPS.map((g) => [g, 0])) as GroupCounts;

const isReadyRow = (row: QueueRow): boolean => !!row.cls && isReady(row.cls);

const oldest = (rows: QueueRow[]): QueueRow | undefined =>
  [...rows].sort((a, b) => queueRowDate(a).localeCompare(queueRowDate(b)))[0];

// Ready cases nobody holds, counted per group (PE-249). A case the viewer holds is not waiting.
export function waitingCounts(rows: QueueRow[], viewer: string, now: Date): GroupCounts & { total: number } {
  const counts = zeroCounts();
  let total = 0;
  for (const row of rows) {
    if (!isReadyRow(row) || rowHoldStatus(row, viewer, now).kind !== "waiting") continue;
    const group = row.cls?.group;
    if (!group) continue;
    counts[group] += 1;
    total += 1;
  }
  return { ...counts, total };
}

type DoneReview = { at: number; id: string; group: QueueGroup };

// The viewer's completed reviews today (PE-410): finished today, not deleted, taken by the viewer, stamped with the
// screening they cover, and that screening in a group.
function todaysReviews(
  reviews: CachedEncounter[],
  screenings: CachedEncounter[],
  viewer: string,
  now: Date,
): DoneReview[] {
  const done: DoneReview[] = [];
  const byId = new Map(screenings.map((s) => [s.ID, s]));
  for (const r of reviews) {
    const when = r["Encounter date time"];
    if (r.Voided || !when || !isSameDay(new Date(when), now)) continue;
    const obs = r.observations ?? {};
    if (readObs<string>(obs, IN_REVIEW_BY_CONCEPT) !== viewer) continue;
    const stamp = readObs<string>(obs, REVIEWED_ORAL_SCREENING_CONCEPT);
    const screening = stamp ? byId.get(stamp) : undefined;
    const group = screening ? classify(signalsOf(screening)).group : undefined;
    if (group) done.push({ at: Date.parse(when), id: r.ID, group });
  }
  return done;
}

/**
 * One pass over the viewer's completed reviews today: the count per group of the screening each covers (Reviewed today),
 * and the group of the latest one, null before the first (PE-410). Ties on the time go to the larger review id, so the
 * answer never depends on the order of the store.
 */
export function reviewsToday(
  reviews: CachedEncounter[],
  screenings: CachedEncounter[],
  viewer: string,
  now: Date,
): { reviewed: GroupCounts; last: QueueGroup | null } {
  const reviewed = zeroCounts();
  let latest: DoneReview | null = null;
  for (const r of todaysReviews(reviews, screenings, viewer, now)) {
    reviewed[r.group] += 1;
    if (!latest || r.at > latest.at || (r.at === latest.at && r.id > latest.id)) latest = r;
  }
  return { reviewed, last: latest?.group ?? null };
}

/**
 * The clinician's own order for the day (PE-304): the groups rotated by a hash of the username and the local date,
 * so clinicians' first groups are spread over the four (two can still share one on a given day), and each one's first
 * group changes from day to day. It is the turn until their first review today (`turnOrder`). Before PE-304,
 * every clinician's first case of the day was in the same group.
 */
export function groupOrderFor(viewer: string, now: Date): QueueGroup[] {
  let hash = 0x811c9dc5;
  for (const ch of `${viewer}|${format(now, "yyyy-MM-dd")}`) {
    hash ^= ch.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const offset = hash % QUEUE_GROUPS.length;
  return [...QUEUE_GROUPS.slice(offset), ...QUEUE_GROUPS.slice(0, offset)];
}

/**
 * The turn (PE-410): the groups in `QUEUE_GROUPS` order, starting after the group of the clinician's last completed
 * review today; the clinician's own order of the day (`groupOrderFor`) before the first.
 */
export function turnOrder(last: QueueGroup | null, viewer: string, now: Date): QueueGroup[] {
  if (!last) return groupOrderFor(viewer, now);
  const after = QUEUE_GROUPS.indexOf(last) + 1;
  return [...QUEUE_GROUPS.slice(after), ...QUEUE_GROUPS.slice(0, after)];
}

// The first group in `order` (the turn) with a case waiting; null when nothing waits.
export function chooseGroup(waiting: GroupCounts, order: readonly QueueGroup[]): QueueGroup | null {
  return order.find((g) => waiting[g] > 0) ?? null;
}

// The panel's hint on how the button picks (PE-410), from the turn's own order.
export const TURN_HINT = `Opens the oldest waiting case of the next group in turn: ${QUEUE_GROUPS.join(" → ")}.`;

// The panel's line on which group the button takes from next (FW13: "an" before a vowel). A failed press leaves the
// line out: the cases it failed on are not in `next`, and the error under the button says what happened.
export function nextCaseLine(next: QueueGroup | null, held: boolean, failed: boolean): string | null {
  if (!next) return failed ? null : held ? "No other cases pending review." : "No cases pending review.";
  return `Next case will be ${/^[aeiou]/i.test(next) ? "an" : "a"} ${next} case.`;
}

// The panel's button: Start review, or Continue case with the held case's id (PE-305).
export function nextCaseButtonLabel(held: { caseId: string | null } | null): string {
  return held ? `Continue case ${held.caseId ?? ""}`.trim() : "Start review";
}

export function nextCaseIn(rows: QueueRow[], group: QueueGroup, viewer: string, now: Date): QueueRow | undefined {
  return oldest(
    rows.filter((r) => isReadyRow(r) && rowReason(r) === group && rowHoldStatus(r, viewer, now).kind === "waiting"),
  );
}

export function heldByViewer(rows: QueueRow[], viewer: string, now: Date): QueueRow | undefined {
  return oldest(rows.filter((r) => rowHoldStatus(r, viewer, now).kind === "mine"));
}

/**
 * The next group and the case to continue, as the panel shows them, leaving out the cases the last press passed over
 * (refused or failed). A light refresh still lists such a case, for instance one refused because its screening has a
 * review the queue's read missed, and a press would only be refused on it again. The next press tries every case
 * afresh, from a queue rebuilt from fresh reviews (queueForPress).
 */
export function nextAndHeld(
  rows: QueueRow[],
  last: QueueGroup | null,
  passedOver: ReadonlySet<string>,
  viewer: string,
  now: Date,
): { next: QueueGroup | null; held: QueueRow | undefined } {
  const left = passedOver.size > 0 ? rows.filter((r) => !passedOver.has(queueRowKey(r))) : rows;
  return {
    next: chooseGroup(waitingCounts(left, viewer, now), turnOrder(last, viewer, now)),
    held: heldByViewer(left, viewer, now),
  };
}

/**
 * Review next case (PE-249): the oldest waiting case of the next group in turn after `last`, the group of the viewer's
 * last review today, taken with `take`. A refused case moves on to the next waiting case of that group; a group whose
 * cases are all refused is set aside and the group is chosen again from the rest. `held`, the case the viewer already
 * holds, is taken again first, so Continue case renews the hold before the page opens (FW12); when it cannot be, the
 * press goes on to the waiting cases. A case whose take fails is logged and passed over like a refusal, so one broken case cannot stop every press (FW1). The taken
 * review's uuid; null once every candidate is refused; one error when nothing was taken and at least one take failed.
 * The keys of the cases refused or failed go into `passedOver`, when given, for `nextAndHeld`.
 */
export async function takeNextCase(
  rows: QueueRow[],
  last: QueueGroup | null,
  viewer: string,
  now: Date,
  take: (row: QueueRow) => Promise<TakeResult>,
  held?: QueueRow,
  passedOver?: Set<string>,
): Promise<string | null> {
  let failures = 0;
  let firstFailure: unknown;
  const attempt = async (row: QueueRow): Promise<string | null> => {
    try {
      const result = await take(row);
      if ("reviewUuid" in result) return result.reviewUuid;
      passedOver?.add(queueRowKey(row));
      return null;
    } catch (err) {
      console.error(`Review next case: could not take case ${queueRowKey(row)}`, err);
      passedOver?.add(queueRowKey(row));
      failures += 1;
      firstFailure ??= err;
      return null;
    }
  };

  if (held) {
    const renewed = await attempt(held);
    if (renewed) return renewed;
  }
  const tried = new Set<string>(held ? [queueRowKey(held)] : []);
  const untried = () => rows.filter((r) => !tried.has(queueRowKey(r)));
  const waiting: GroupCounts = { ...waitingCounts(rows, viewer, now) };
  const order = turnOrder(last, viewer, now);
  for (let group = chooseGroup(waiting, order); group; group = chooseGroup(waiting, order)) {
    for (let row = nextCaseIn(untried(), group, viewer, now); row; row = nextCaseIn(untried(), group, viewer, now)) {
      tried.add(queueRowKey(row));
      const reviewUuid = await attempt(row);
      if (reviewUuid) return reviewUuid;
    }
    waiting[group] = 0;
  }
  if (failures > 0) {
    throw new Error(`Could not take ${failures === 1 ? "a case" : `${failures} cases`}`, { cause: firstFailure });
  }
  return null;
}
