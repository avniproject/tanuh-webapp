// A user's answers that did not reach Avni because somebody else saved the form first. When the case is opened they are
// taken out of this browser's copy, which the next change to the form would write over (copies.ts), and kept apart. The
// page shows them beside what is saved until the user puts them back into the form or dismisses them.
import { format } from "date-fns";
import type { EncounterApiResponse } from "@/api/types";
import type { Answers, AnswerValue } from "@/forms/engine/answers";
import { allElements, isReadOnly, type ElementDef } from "@/forms/engine/formDef";
import { answerText } from "@/forms/readonly/answered";
import type { Aside } from "./asideStore";
import { CLINICIAN_FORMS, type ClinicianFormKey } from "./breastConcepts";
import { savedView, type WomanCase } from "./womanCase";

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

/** A form's answers with those set aside put back. A file joins the ones there now; any other answer takes the place of the one there now. */
export function withAside(woman: WomanCase, form: ClinicianFormKey, now: Answers, aside: Aside): Answers {
  const next = { ...now };
  for (const { element } of asideRows(woman, form, aside)) {
    const { uuid, dataType } = element.concept;
    const mine = aside.answers[uuid];
    next[uuid] = dataType === "File" ? [...new Set([...files(now[uuid]), ...files(mine)])] : (mine ?? undefined);
  }
  return next;
}

/** What is said above them. `saved`: the form as Avni holds it now, null when it is gone; `me`: the signed-in username. */
export function asideNote(form: ClinicianFormKey, { savedAt }: Aside, saved: EncounterApiResponse | null, me: string): string {
  const by = saved?.audit?.["Last modified by"];
  const why = !saved
    ? "the form was removed from Avni"
    : by === me
      ? "the form was saved under your own login, in another window or on another computer,"
      : `${by || "someone else"} saved the form`;
  return `Your answers to ${CLINICIAN_FORMS[form].title} of ${format(new Date(savedAt), "d MMM yyyy, HH:mm")} were not saved, because ${why} before they were sent. These differ from what is saved now:`;
}
