// What a form screen needs after every change: the answers with the form's computed values written
// in, each question's status, what is still missing, and each section's progress.
import type { AnswerValue, Answers, FieldValue, Row } from "./answers";
import { isBlank } from "./answers";
import type { ElementDef, FormDef, PageDef } from "./formDef";
import { allElements, breaksFormat, breaksRange, childrenOf, isQuestionGroup, isReadOnly } from "./formDef";
import { isVisible, runFormRules, statusKey, type Statuses, type Subject, type VisitDraft } from "./ruleRunner";

export interface FormView {
  /** The answers of the questions shown now: what counts, and what is sent. */
  answers: Answers;
  statuses: Statuses;
  /**
   * Those answers, and beside them what was given to questions hidden since. The screen holds these, so an answer or a
   * file taken off the form by a wrong tap is back once its question is.
   */
  kept: Answers;
}

function computed(element: ElementDef, value: unknown): FieldValue | undefined {
  if (value === null || value === undefined) return undefined;
  const { concept } = element;
  if (concept.dataType === "Coded") {
    // A rule names a coded answer by its name or its uuid.
    const one = (v: unknown) => concept.answers.find((a) => a.uuid === v || a.name === v)?.uuid;
    if (Array.isArray(value)) return value.map(one).filter((u): u is string => !!u);
    return one(value);
  }
  if (concept.dataType === "Numeric") return typeof value === "number" ? value : Number(value);
  return value instanceof Date ? value.toISOString() : String(value);
}

const rowsOf = (answers: Answers, group: ElementDef): Row[] => (answers[group.concept.uuid] as Row[] | undefined) ?? [];

/**
 * A coded answer without the choices its question's rule has taken away: undefined when nothing of it
 * is left, and the same value when nothing was taken. Avni's own library does the same
 * (openchs-models ObservationsHolder.removeNonApplicableAnswers).
 */
function withoutSkipped(element: ElementDef, statuses: Statuses, value: AnswerValue | undefined, row?: number): AnswerValue | undefined {
  const skipped = statuses.get(statusKey(element.uuid, row))?.hiddenAnswers ?? [];
  if (!skipped.length || element.concept.dataType !== "Coded") return value;
  if (typeof value === "string") return skipped.includes(value) ? undefined : value;
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return value;
  const left = (value as string[]).filter((v) => !skipped.includes(v));
  if (left.length === value.length) return value;
  return left.length ? left : undefined;
}

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const sameValues = (a: Answers, b: Answers): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((key) => same(a[key], b[key]));

/**
 * What the rules leave of `from`: no answer of a question that is not shown, no choice a shown question no longer
 * offers, and the value of every question a rule computes. At the top of the form and in each group row.
 */
function shownOf(form: FormDef, statuses: Statuses, from: Answers): Answers {
  const next: Answers = { ...from };
  const put = (e: ElementDef, value: AnswerValue | undefined) => {
    if (value === undefined) delete next[e.concept.uuid];
    else next[e.concept.uuid] = value;
  };
  for (const e of allElements(form)) {
    if (e.parentUuid) continue;
    if (!isVisible(statuses, e)) {
      put(e, undefined);
      continue;
    }
    if (!isQuestionGroup(e)) {
      put(e, computed(e, statuses.get(statusKey(e.uuid))?.value) ?? withoutSkipped(e, statuses, next[e.concept.uuid]));
      continue;
    }
    if (next[e.concept.uuid] === undefined) continue;
    const children = childrenOf(form, e);
    put(
      e,
      rowsOf(next, e).map((row, i) => {
        const copy: Row = { ...row };
        for (const c of children) {
          const left = isVisible(statuses, c, i) ? withoutSkipped(c, statuses, row[c.concept.uuid], i) : undefined;
          if (left === undefined) delete copy[c.concept.uuid];
          else copy[c.concept.uuid] = left as FieldValue;
        }
        return copy;
      }),
    );
  }
  return next;
}

/** The answers the screen holds on to: the shown ones as they now stand, and those of hidden questions and hidden row fields as they were given. */
function keptOf(form: FormDef, statuses: Statuses, given: Answers, shown: Answers): Answers {
  const kept: Answers = { ...shown };
  for (const e of allElements(form)) {
    const before = given[e.concept.uuid];
    if (e.parentUuid || before === undefined) continue;
    if (!isVisible(statuses, e)) kept[e.concept.uuid] = before;
    else if (isQuestionGroup(e)) {
      const rows = rowsOf(given, e);
      const hidden = childrenOf(form, e);
      kept[e.concept.uuid] = rowsOf(shown, e).map((row, i) => ({
        ...row,
        ...Object.fromEntries(
          hidden.filter((c) => !isVisible(statuses, c, i) && rows[i]?.[c.concept.uuid] !== undefined).map((c) => [c.concept.uuid, rows[i][c.concept.uuid]]),
        ),
      }));
    }
  }
  return kept;
}

/**
 * Runs the form's rules, writes any value a rule computes into the answers, and leaves out the answer of every question
 * that is not shown. A computed value can decide another question, and an answer left out can hide the questions it had
 * opened, so the rules run again until nothing changes. Avni's own data entry does the same: a hidden answer is never
 * counted or sent. Each round starts again from everything given, so a question that only a hidden answer had hidden
 * has its own answer back. Should two rules keep undoing each other, answers are only taken away after ten rounds.
 */
export function evaluate(form: FormDef, given: Answers, subject: Subject, draft: VisitDraft): FormView {
  let shown = given;
  let statuses = runFormRules(form, shown, subject, draft);
  for (let round = 0; round < 20; round++) {
    const next = shownOf(form, statuses, round < 10 ? given : shown);
    if (sameValues(next, shown)) break;
    shown = next;
    statuses = runFormRules(form, shown, subject, draft);
  }
  const answers = shownOf(form, statuses, shown);
  return { answers, statuses, kept: keptOf(form, statuses, given, answers) };
}

export interface Missing {
  element: ElementDef;
  /** The row of its question group, for a row field. */
  row?: number;
}


/** Every visible mandatory question still unanswered. A question group's row fields count once per row. */
export function missingMandatory(form: FormDef, statuses: Statuses, answers: Answers): Missing[] {
  const missing: Missing[] = [];
  for (const e of allElements(form)) {
    if (e.parentUuid || !isVisible(statuses, e)) continue;
    if (isQuestionGroup(e)) {
      const rows = rowsOf(answers, e);
      if (e.mandatory && rows.length === 0) missing.push({ element: e });
      rows.forEach((row, i) => {
        for (const child of childrenOf(form, e)) {
          if (child.mandatory && isVisible(statuses, child, i) && isBlank(row[child.concept.uuid])) {
            missing.push({ element: child, row: i });
          }
        }
      });
      continue;
    }
    if (e.mandatory && isBlank(answers[e.concept.uuid] as AnswerValue | undefined)) missing.push({ element: e });
  }
  return missing;
}

/** Typed answers that break their question's pattern or range: at the top of the form and in each group row. */
export function misformedAnswers(form: FormDef, statuses: Statuses, answers: Answers): Missing[] {
  const wrong = (e: ElementDef, value: unknown) => breaksFormat(e, value) || breaksRange(e, value);
  const out: Missing[] = [];
  for (const e of allElements(form)) {
    if (e.parentUuid || !isVisible(statuses, e)) continue;
    if (isQuestionGroup(e)) {
      rowsOf(answers, e).forEach((row, i) => {
        for (const child of childrenOf(form, e)) {
          if (isVisible(statuses, child, i) && wrong(child, row[child.concept.uuid])) out.push({ element: child, row: i });
        }
      });
      continue;
    }
    if (wrong(e, answers[e.concept.uuid])) out.push({ element: e });
  }
  return out;
}

export interface SectionProgress {
  /** Visible mandatory questions in the section, and how many of them are answered. */
  total: number;
  done: number;
  /** No question of the section applies to this woman. */
  notApplicable: boolean;
}

export function sectionProgress(form: FormDef, page: PageDef, view: FormView): SectionProgress {
  const visible = page.elements.filter((e) => !e.parentUuid && isVisible(view.statuses, e));
  const inPage = new Set(page.elements.map((e) => e.uuid));
  const missing = missingMandatory(form, view.statuses, view.answers).filter((m) => inPage.has(m.element.uuid));
  let total = 0;
  for (const e of visible) {
    if (isQuestionGroup(e)) {
      if (e.mandatory) total++;
      rowsOf(view.answers, e).forEach((_, i) => {
        total += childrenOf(form, e).filter((c) => c.mandatory && isVisible(view.statuses, c, i)).length;
      });
    } else if (e.mandatory) total++;
  }
  // A section showing only values the form computes has nothing to ask.
  const asks = visible.some((e) => !isReadOnly(e));
  return { total, done: total - Math.min(missing.length, total), notApplicable: !asks };
}

/** Progress over the whole form, for the bar at the foot of the screen. */
export function formProgress(form: FormDef, view: FormView): { total: number; done: number } {
  return form.pages
    .map((p) => sectionProgress(form, p, view))
    .reduce((sum, p) => ({ total: sum.total + p.total, done: sum.done + p.done }), { total: 0, done: 0 });
}
