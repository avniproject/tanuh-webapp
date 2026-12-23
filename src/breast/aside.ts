// A user's answers that did not reach Avni because somebody else saved the form first. When the case is opened they are
// taken out of this browser's copy, which the next change to the form would write over (copies.ts), and kept apart. The
// page shows them beside what is saved until the user puts them back into the form or dismisses them. When the form was
// discarded, what else was on it is offered with them, or only shown once somebody else has begun the form again.
import { format } from "date-fns";
import { isBlank, type Answers, type AnswerValue } from "@/forms/engine/answers";
import { allElements, isReadOnly, type ElementDef } from "@/forms/engine/formDef";
import { isVisible, statusKey, type Statuses } from "@/forms/engine/ruleRunner";
import { answerText } from "@/forms/readonly/answered";
import { restOf, type Aside } from "./asideStore";
import { CLINICIAN_FORMS, begunBy, type ClinicianFormKey } from "./breastConcepts";
import { openedView, viewOf, type WomanCase } from "./womanCase";

export interface AsideRow {
  element: ElementDef;
  /** In words, "" for none. */
  mine: string;
  saved: string;
  /** What goes back into the form: null to clear it, and of files those that are not on it. */
  value: AnswerValue | null;
  /** It goes nowhere: it was on a form that somebody else has begun again since (asideStore.ts, Aside.anew). */
  reading?: true;
}

const files = (value: AnswerValue | null | undefined): string[] => (Array.isArray(value) ? (value as string[]) : []);
const isFile = (e: ElementDef): boolean => e.concept.dataType === "File";
const isPlace = (e: ElementDef): boolean => e.concept.dataType === "Location";
/** A hospital is an id when it was picked here, and a name when Avni gave it back. */
const placeOf = (woman: WomanCase, e: ElementDef, value: AnswerValue | null | undefined) => woman.placesOf(e).find((p) => p.uuid === value || p.name === value);
const inWords = (woman: WomanCase, form: ClinicianFormKey, e: ElementDef, value: AnswerValue | null | undefined): string =>
  (isPlace(e) && placeOf(woman, e, value)?.name) || answerText(woman.forms[form], e, value ?? undefined);

/**
 * The questions where these answers differ from the form as Avni holds it now, or a new form as it opens. What else was on
 * a discarded form counts only where there is no answer now, unless it is a file or there to be read. A hospital that is
 * to go back counts only when the form offers it. The user's own files and those of a discarded form are one row, unless
 * the latter are there to be read.
 */
export function asideRows(woman: WomanCase, form: ClinicianFormKey, { answers, rest = {}, anew }: Aside): AsideRow[] {
  const opened = openedView(woman, form).kept;
  const words = (e: ElementDef, value: AnswerValue | null | undefined) => inWords(woman, form, e, value);
  return allElements(woman.forms[form])
    .filter((e) => !isReadOnly(e))
    .flatMap((element): AsideRow[] => {
      const { uuid } = element.concept;
      const now = opened[uuid];
      const reading = uuid in rest && anew !== undefined;
      const only = reading ? { reading } : {};
      if (isFile(element)) {
        const [own, old] = [files(answers[uuid]), files(rest[uuid])];
        const row = (links: string[], more = {}): AsideRow[] => {
          const missing = [...new Set(links)].filter((link) => !files(now).includes(link));
          return missing.length ? [{ element, mine: `${missing.length} file${missing.length === 1 ? "" : "s"} not attached`, saved: words(element, now), value: missing, ...more }] : [];
        };
        return reading ? [...row(own), ...row(old, only)] : row([...old, ...own]);
      }
      if (!(uuid in answers) && !(uuid in rest && (reading || isBlank(now)))) return [];
      const mine = uuid in answers ? answers[uuid] : rest[uuid];
      const value = isPlace(element) && !isBlank(mine) && !reading ? placeOf(woman, element, mine)?.uuid : mine;
      const row = { element, mine: words(element, mine), saved: words(element, now), ...only };
      return value === undefined || row.mine === row.saved ? [] : [{ ...row, value }];
    });
}

/** Only these rows of what is set aside, null when there are none. */
export function onlyRows(aside: Aside, rows: AsideRow[]): Aside | null {
  if (!rows.length) return null;
  const of = (part: Aside["answers"] = {}): Aside["answers"] =>
    Object.fromEntries(
      rows.flatMap(({ element, value }): Array<[string, AnswerValue | null]> => {
        const { uuid } = element.concept;
        if (!isFile(element)) return uuid in part ? [[uuid, value]] : [];
        const here = files(part[uuid]).filter((link) => files(value).includes(link));
        return here.length ? [[uuid, here]] : [];
      }),
    );
  return { ...aside, answers: of(aside.answers), rest: restOf(of(aside.rest)) };
}

/**
 * What of these answers goes on waiting, null when nothing does. One that Avni holds now has gone in, and one to a
 * question the user has answered `again` and saved is not what they mean any more. What else was on a discarded form is
 * there to be read only once a colleague has begun it anew. `me`: the signed-in username.
 */
export function stillApart(woman: WomanCase, form: ClinicianFormKey, aside: Aside, me: string, again: string[] = []): Aside | null {
  const begun = woman.submitted[form];
  const by = begunBy(begun) ?? "";
  const now = { ...aside, anew: aside.rest && begun && (by !== me || aside.anew === me) ? by : undefined };
  return onlyRows(
    now,
    asideRows(woman, form, now).filter(({ element }) => isFile(element) || !again.includes(element.concept.uuid)),
  );
}

/** Whether a question is asked now, and offers this answer to it. */
const takes =
  (statuses: Statuses) =>
  ({ element, value }: AsideRow): boolean => {
    const skipped = statuses.get(statusKey(element.uuid))?.hiddenAnswers ?? [];
    return isVisible(statuses, element) && ![value].flat().some((v) => typeof v === "string" && skipped.includes(v));
  };

/**
 * A form's answers with those set aside put back. A file joins the ones there now; any other answer takes the place of the
 * one there now, unless that was given since (`newer`): `changed` are the questions the user has changed on this version
 * of the form. `left`: those that did not go back, as the form does not ask for them now or does not offer that choice.
 * In the form they would show nowhere, and the next save would take them off, with what is there now. `since`: those that
 * wait, as another answer to them was saved after the page had shown the case as `seen`: the user looks at that one
 * first. `reading`: those that are only there to be read.
 */
export function withAside(
  woman: WomanCase,
  form: ClinicianFormKey,
  now: Answers,
  aside: Aside,
  changed: string[] = [],
  seen: WomanCase = woman,
): { answers: Answers; back: AsideRow[]; left: AsideRow[]; since: AsideRow[]; newer: AsideRow[]; reading: AsideRow[] } {
  const givenSince = ({ element, mine }: AsideRow): boolean => {
    const { uuid } = element.concept;
    if (isFile(element) || inWords(woman, form, element, now[uuid]) === mine) return false;
    return uuid in aside.answers ? changed.includes(uuid) : !isBlank(now[uuid]);
  };
  const shown = openedView(seen, form).kept;
  const savedSince = ({ element, saved }: AsideRow): boolean => !isFile(element) && !!saved && saved !== inWords(seen, form, element, shown[element.concept.uuid]);
  const all = asideRows(woman, form, aside);
  const [reading, rows] = [all.filter((row) => row.reading), all.filter((row) => !row.reading)];
  const newer = rows.filter(givenSince);
  const since = rows.filter((row) => !newer.includes(row) && savedSince(row));
  const older = rows.filter((row) => !newer.includes(row) && !since.includes(row));
  const put = (some: AsideRow[]): Answers => {
    const next = { ...now };
    for (const { element, value } of some) {
      const { uuid } = element.concept;
      next[uuid] = isFile(element) ? [...new Set([...files(now[uuid]), ...files(value)])] : (value ?? undefined);
    }
    return next;
  };
  const taken = takes(viewOf(woman, form, put(older)).statuses);
  const [back, left] = [older.filter(taken), older.filter((row) => !taken(row))];
  return { answers: put(back), back, left, since, newer, reading };
}

/** What became of answers that were to go back into a form. */
export interface PutBack {
  form: ClinicianFormKey;
  /** The form was submitted before, so its button says Update. */
  update: boolean;
  /** How many are changes to the form again. */
  back: number;
  /** How many stay set aside, because the form does not ask for them now or does not offer that choice. */
  left: number;
  /** How many stay set aside, because another answer to them was saved after the page had listed them. */
  since?: number;
  /** How many the user has answered again since: the newer answer stays, and the older one is not listed any more. */
  newer: number;
  /** They are not all the user's: what else was on a discarded form is among them, or a colleague's (asideStore.ts, Aside.mixed). */
  whole?: true;
  /** What else was on it stays listed, to be read only: who has begun the form again since (asideStore.ts, Aside.anew). */
  anew?: string;
  /** This browser could not keep the form with them in it, so all of them stay set aside. */
  refused?: true;
}

/** What the page says of it, under the ones that stay listed. */
export function putBackNote({ anew, since, ...became }: PutBack): { text: string; tone: "success" | "warning" } {
  const { title } = CLINICIAN_FORMS[became.form];
  const none = !became.back && !became.left && !became.newer;
  if (!since && anew === undefined) return ownPutBack(became, "Your answers");
  const who = anew || "someone else";
  if (!since && none) {
    return { tone: "warning", text: `Nothing was put back in ${title}, because ${who} has begun it again. What was on the old form stays listed above, for reading only.` };
  }
  const said = [since && none ? `Nothing was put back in ${title} yet.` : ownPutBack(became, anew === undefined ? "Your answers" : "Your last answers").text];
  if (since) {
    const [questions, stay, hold] = since === 1 ? ["one question", "that one stays", "it still holds"] : [`${since} questions`, "those stay", "they still hold"];
    said.push(`Somebody has saved another answer to ${questions} since the list came up, so ${stay} listed above.`, `Look at what is saved there now, then put yours back if ${hold}.`);
  }
  if (anew !== undefined) said.push(`What else was on the old form was not put back, because ${who} has begun this one again: it stays listed above, for reading only.`);
  return { tone: "warning", text: said.join(" ") };
}

function ownPutBack({ form, update, back, left, newer, whole, refused }: Omit<PutBack, "anew" | "since">, yours: string): { text: string; tone: "success" | "warning" } {
  const { title } = CLINICIAN_FORMS[form];
  const these = whole ? "The answers" : yours;
  const notAsked = "the form no longer asks for them or offers that choice";
  const kept = newer ? " Where you had answered again since, the newer answer stays." : "";
  const next = update ? "press Update" : "submit it";
  if (refused) return { tone: "warning", text: "This browser could not take your answers back into the form. Type them in again." };
  if (back && left) {
    return {
      tone: "warning",
      text: `${these} are back in ${title}, except those still listed above: ${notAsked}, because of another answer on it or a corrected screening.${kept} Check the form, then ${next}.`,
    };
  }
  if (back) return { tone: "success", text: `${these} are back in ${title}.${kept} Check them, then ${next}.` };
  if (left) {
    return {
      tone: "warning",
      text: `${these} are not back in ${title}: ${notAsked}. If that comes from another answer on it, correct that one first, then put yours back. If the screening was corrected, they no longer apply.${kept}`,
    };
  }
  if (newer) return { tone: "success", text: `You have answered these again since, so your newer answers stay in ${title}.` };
  return { tone: "success", text: `${title} has the same answers as yours now, so nothing had to be put back.` };
}

/** What is said above them. `me`: the signed-in username. */
export function asideNote(form: ClinicianFormKey, aside: Aside, me: string): string {
  const { title } = CLINICIAN_FORMS[form];
  const { savedAt, by, anew } = aside;
  const when = format(new Date(savedAt), "d MMM yyyy, HH:mm");
  if (aside.rest && anew !== undefined) {
    const begun = anew === me ? "under your own login, in another window or on another computer" : `by ${anew || "someone else"}`;
    const replaced = `The ${title} you were filling in was replaced by another one, begun ${begun}`;
    return Object.keys(aside.answers).length
      ? `${replaced}, so your last answers (${when}) were not saved. What else was on the old form is listed below them, for reading only:`
      : `${replaced}. This was on the old form, whoever entered it, for reading only:`;
  }
  if (aside.rest) {
    return `${title} was discarded or deleted before your last answers (${when}) were sent. This is what was on it, whoever entered it, with your last answers:`;
  }
  const why =
    by === null
      ? "the form was discarded or deleted"
      : by === me
        ? "the form was saved under your own login, in another window or on another computer,"
        : `${by || "someone else"} saved the form`;
  if (aside.mixed) return `Your last answers to ${title} (${when}) were not saved, because ${why} before they were sent. This is all that was on your form and differs from what is saved now, whoever entered it:`;
  return `Your answers to ${title} of ${when} were not saved, because ${why} before they were sent. These differ from what is saved now:`;
}
