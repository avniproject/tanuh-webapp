// What of a form is not on the screen and still matters: results and files under a question that an answer has hidden,
// and saved answers a later correction of the screening has closed. A save takes neither off the case unasked.
import { isBlank, type Answers } from "@/forms/engine/answers";
import { allElements, type ElementDef, type FormDef } from "@/forms/engine/formDef";
import type { FormView } from "@/forms/engine/formState";
import { isVisible } from "@/forms/engine/ruleRunner";
import { answerText } from "@/forms/readonly/answered";
import { IMAGING_OBS } from "./imaging";

export interface Leaving {
  /** "results": an answer on this form hides them. "closed": the screening no longer asks for them. */
  kind: "results" | "closed";
  answers: Array<{ label: string; text: string }>;
}

/** What hospital staff would have to find and enter again: every file, and the results read from it. */
const RESULTS: readonly string[] = [IMAGING_OBS.mammogramBirads, IMAGING_OBS.density, IMAGING_OBS.ultrasoundBirads, IMAGING_OBS.biopsyResult];
const isResult = (e: ElementDef): boolean => e.concept.dataType === "File" || RESULTS.includes(e.concept.name);

const hiddenIn = (form: FormDef, view: FormView): ElementDef[] =>
  allElements(form).filter((e) => !e.parentUuid && !isVisible(view.statuses, e) && !isBlank(view.kept[e.concept.uuid]));

/** The questions with a result or a file that an answer on the form hides now. */
export const hiddenResults = (form: FormDef, view: FormView): ElementDef[] => hiddenIn(form, view).filter(isResult);

/** Whether one of those is held by this browser alone: added or changed since the form was last saved to Avni. */
export const unsentResults = (form: FormDef, view: FormView, saved: FormView | null): boolean =>
  hiddenResults(form, view).some((e) => JSON.stringify(view.kept[e.concept.uuid]) !== JSON.stringify(saved?.kept[e.concept.uuid]));

/**
 * The questions Avni has an answer to and the form no longer asks: hidden already when the saved answers are read by
 * today's rules (`saved`), so it was not the clinician's change that closed them but one to the screening.
 */
export function closedQuestions(form: FormDef, view: FormView, saved: FormView | null): ElementDef[] {
  if (!saved) return [];
  return hiddenIn(form, saved).filter((e) => !isResult(e) && !isVisible(view.statuses, e));
}

/** What a submit of this form would take off the case without the clinician having cleared it, or null. `leftAlone`: the save does not touch that question. */
export function leavingOf(form: FormDef, view: FormView, saved: FormView | null, leftAlone: (e: ElementDef) => boolean): Leaving | null {
  const named = (questions: ElementDef[], from: Answers) =>
    questions
      .filter((e) => !leftAlone(e))
      .map((e) => ({ label: e.name, text: answerText(form, e, from[e.concept.uuid]) }))
      .filter((a) => a.text !== "");
  const results = named(hiddenResults(form, view), view.kept);
  if (results.length) return { kind: "results", answers: results };
  const closed = saved ? named(closedQuestions(form, view, saved), saved.kept) : [];
  return closed.length ? { kind: "closed", answers: closed } : null;
}
