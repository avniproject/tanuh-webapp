// What a form screen needs after every change: the answers with the form's computed values written
// in, each question's status, what is still missing, and each section's progress.
import type { AnswerValue, Answers, FieldValue, Row } from "./answers";
import { isBlank } from "./answers";
import type { ElementDef, FormDef, PageDef } from "./formDef";
import { allElements, breaksFormat, breaksRange, childrenOf, isQuestionGroup, isReadOnly } from "./formDef";
import { isVisible, runFormRules, statusKey, type Statuses, type Subject, type VisitDraft } from "./ruleRunner";

export interface FormView {
  answers: Answers;
  statuses: Statuses;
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

/** The answers without those of questions that are not shown: at the top of the form and in each group row. */
function withoutHidden(form: FormDef, statuses: Statuses, answers: Answers): { answers: Answers; changed: boolean } {
  const next: Answers = { ...answers };
  let changed = false;
  for (const e of allElements(form)) {
    if (e.parentUuid) continue;
    if (!isVisible(statuses, e)) {
      if (next[e.concept.uuid] !== undefined) {
        delete next[e.concept.uuid];
        changed = true;
      }
      continue;
    }
    if (!isQuestionGroup(e)) continue;
    const rows = rowsOf(next, e);
    const children = childrenOf(form, e);
    const kept = rows.map((row, i) => {
      const hidden = children.filter((c) => !isVisible(statuses, c, i) && row[c.concept.uuid] !== undefined);
      if (!hidden.length) return row;
      changed = true;
      const copy = { ...row };
      for (const c of hidden) delete copy[c.concept.uuid];
      return copy;
    });
    if (kept.some((row, i) => row !== rows[i])) next[e.concept.uuid] = kept;
  }
  return { answers: next, changed };
}

/**
 * Runs the form's rules, writes any value a rule computes into the answers, and drops the answer of
 * every question that is not shown. A computed value can decide another question, and a dropped
 * answer can hide the questions it had opened, so the rules run again until nothing changes (ten
 * passes at most). Avni's own data entry does the same: a hidden answer is never kept or sent.
 */
export function evaluate(form: FormDef, answers: Answers, subject: Subject, draft: VisitDraft): FormView {
  let current = answers;
  let statuses = runFormRules(form, current, subject, draft);
  for (let pass = 0; pass < 10; pass++) {
    let changed = false;
    const next: Answers = { ...current };
    for (const e of allElements(form)) {
      if (e.parentUuid) continue;
      const value = computed(e, statuses.get(statusKey(e.uuid))?.value);
      if (value === undefined || JSON.stringify(next[e.concept.uuid]) === JSON.stringify(value)) continue;
      next[e.concept.uuid] = value;
      changed = true;
    }
    const shown = withoutHidden(form, statuses, next);
    if (!changed && !shown.changed) break;
    current = shown.answers;
    statuses = runFormRules(form, current, subject, draft);
  }
  return { answers: current, statuses };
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
