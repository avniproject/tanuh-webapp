// A save whose answer did not come back may have reached Avni all the same. What it said is kept until that is known, so
// the page can tell its own save from a colleague's: Avni then holds what it had, with that save written over it, and
// nothing else. A login and a time would not tell them apart, since two people may work under one login.
import type { EncounterApiResponse } from "@/api/types";
import { placeName, type Answers } from "@/forms/engine/answers";
import type { Observations } from "./imaging";
import { formAnswers } from "./version";

export interface Sent {
  /** The form as it stood when it went, as this browser's copy keeps it (drafts.ts). */
  answers: Answers;
  /** What Avni holds of the visit once the save is in. */
  observations: Observations;
}

/**
 * A visit's answers with a save written over them. A null takes an answer off, as Avni's partial update does, and a
 * place, which is sent as its uuid, is known by its name from then on.
 */
export function asSaved(visit: EncounterApiResponse | null, said: Observations, places: ReadonlyMap<unknown, string>): Observations {
  const named = Object.entries(said).map(([name, value]) => [name, places.get(value) ?? value]);
  return formAnswers({ ...visit?.observations, ...Object.fromEntries(named) });
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** One spelling for each value: a list of one is that one, and a record's fields are in order, without the empty ones. */
function plain(v: unknown): unknown {
  if (Array.isArray(v)) return v.length === 1 ? plain(v[0]) : v.map(plain);
  if (!isRecord(v)) return v;
  return Object.entries(v)
    .filter(([, x]) => x != null)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, x]) => [k, plain(x)]);
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/**
 * Whether Avni still holds what a save said a moment after it answered: each answer in the words it was sent in, or in
 * those of Avni's `answer` to that save. The answer names a hospital, which was sent as a uuid. Who saved last does not
 * tell, since two computers may work under one login.
 */
export function stillHolds(now: Observations, said: Observations, answer: Observations): boolean {
  const [held, sent, answered] = [now, said, answer].map(formAnswers);
  return Object.keys(said).every((name) => same(held[name], sent[name]) || same(held[name], answered[name]));
}

/** Whether somebody else saved the visit between the look before a save and that save, going by the answers it said nothing of. */
export function crossed(before: Observations, after: Observations, said: Observations): boolean {
  const unsaid = (o: Observations) => Object.fromEntries(Object.entries(o).filter(([name]) => !(name in said)));
  return !sameObservations(unsaid(after), unsaid(before));
}

/** Whether Avni holds exactly what is expected of it, question by question. A hospital that was picked is expected by its name (asSaved). */
export function sameObservations(held: Observations, expected: Observations): boolean {
  const [a, b] = [formAnswers(held), formAnswers(expected)];
  const inWords = (value: unknown, other: unknown) => (isRecord(value) && typeof other === "string" ? placeName(value) : value);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((name) => same(inWords(a[name], b[name]), b[name]));
}
