// A user's answers that did not reach Avni because somebody else saved the form first. When the case is opened they are
// taken out of this browser's copy, which the next change to the form would write over (copies.ts), and kept apart. The
// page shows them beside what is saved until the user puts them back into the form or dismisses them.
import { format } from "date-fns";
import type { Answers, AnswerValue } from "@/forms/engine/answers";
import { allElements, isReadOnly, type ElementDef } from "@/forms/engine/formDef";
import { isVisible } from "@/forms/engine/ruleRunner";
import { answerText } from "@/forms/readonly/answered";
import type { Aside } from "./asideStore";
import { CLINICIAN_FORMS, type ClinicianFormKey } from "./breastConcepts";
import { savedView, viewOf, type WomanCase } from "./womanCase";

export interface AsideRow {
  element: ElementDef;
  /** In words, "" for none. */
  mine: string;
  saved: string;
}

const files = (value: AnswerValue | null | undefined): string[] => (Array.isArray(value) ? (value as string[]) : []);

/** The questions where these answers differ from what Avni holds now. Of files, only those that are not on the form count. */
export function asideRows(woman: WomanCase, form: ClinicianFormKey, { answers }: Aside): AsideRow[] {
  const saved = savedView(woman, form)?.kept ?? {};
  const words = (e: ElementDef, value: AnswerValue | null | undefined): string =>
    (e.concept.dataType === "Location" && woman.placesOf(e).find((p) => p.uuid === value)?.name) || answerText(woman.forms[form], e, value ?? undefined);
  return allElements(woman.forms[form])
    .filter((e) => !isReadOnly(e) && e.concept.uuid in answers)
    .flatMap((e) => {
      const [mine, now] = [answers[e.concept.uuid], saved[e.concept.uuid]];
      if (e.concept.dataType === "File") {
        const missing = files(mine).filter((link) => !files(now).includes(link)).length;
        return missing ? [{ element: e, mine: `${missing} file${missing === 1 ? "" : "s"} not attached`, saved: words(e, now) }] : [];
      }
      const row = { element: e, mine: words(e, mine), saved: words(e, now) };
      return row.mine === row.saved ? [] : [row];
    });
}

/**
 * A form's answers with those set aside put back. A file joins the ones there now; any other answer takes the place of the
 * one there now. `left`: those that did not go back, as another answer on the form hides their question. In the form they
 * would show nowhere, and the next save would take them off.
 */
export function withAside(woman: WomanCase, form: ClinicianFormKey, now: Answers, aside: Aside): { answers: Answers; back: AsideRow[]; left: AsideRow[] } {
  const rows = asideRows(woman, form, aside);
  const put = (some: AsideRow[]): Answers => {
    const next = { ...now };
    for (const { element } of some) {
      const { uuid, dataType } = element.concept;
      const mine = aside.answers[uuid];
      next[uuid] = dataType === "File" ? [...new Set([...files(now[uuid]), ...files(mine)])] : (mine ?? undefined);
    }
    return next;
  };
  const { statuses } = viewOf(woman, form, put(rows));
  const [back, left] = [true, false].map((asked) => rows.filter(({ element }) => isVisible(statuses, element) === asked));
  return { answers: put(back), back, left };
}

/** What became of answers that were to go back into a form. */
export interface PutBack {
  form: ClinicianFormKey;
  /** The form was submitted before, so its button says Update. */
  update: boolean;
  /** How many are changes to the form again. */
  back: number;
  /** How many stay set aside, because the form does not ask for them now. */
  left: number;
  /** This browser could not keep the form with them in it, so all of them stay set aside. */
  refused?: true;
}

/** What the page says of it, under the ones that stay listed. */
export function putBackNote({ form, update, back, left, refused }: PutBack): { text: string; tone: "success" | "warning" } {
  const { title } = CLINICIAN_FORMS[form];
  const hidden = "the form does not ask for them now, because of another answer on it";
  const next = update ? "press Update" : "submit it";
  if (refused) return { tone: "warning", text: "This browser could not take your answers back into the form. Type them in again." };
  if (back && left) return { tone: "warning", text: `Your answers are back in ${title}, except those still listed above: ${hidden}. Check the form, then ${next}.` };
  if (back) return { tone: "success", text: `Your answers are back in ${title}. Check them, then ${next}.` };
  if (left) return { tone: "warning", text: `Your answers are not back in ${title}: ${hidden}. Correct that answer first, then put yours back.` };
  return { tone: "success", text: `${title} has the same answers as yours now, so nothing had to be put back.` };
}

/** What is said above them. `me`: the signed-in username. */
export function asideNote(form: ClinicianFormKey, { savedAt, by }: Aside, me: string): string {
  const why =
    by === null
      ? "the form was discarded or deleted"
      : by === me
        ? "the form was saved under your own login, in another window or on another computer,"
        : `${by || "someone else"} saved the form`;
  return `Your answers to ${CLINICIAN_FORMS[form].title} of ${format(new Date(savedAt), "d MMM yyyy, HH:mm")} were not saved, because ${why} before they were sent. These differ from what is saved now:`;
}
