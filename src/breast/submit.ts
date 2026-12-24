// Saving a clinician form to Avni: as a new visit on the woman, or as a change to a visit that
// exists (one booked and open, or one already submitted). The app runs the form's show/hide rules
// but not its decision or visit-schedule rules (Avni's web form response does not carry them), so
// the two things those rules do for these forms are done here, as the oral review already does:
// the Encounter ID, and booking the Clinician Assessment after the additional assessment.
import { addDays, endOfDay, startOfDay } from "date-fns";
import { computeNextEncounterId, isScheduled, type PatchEncounterBody, type UpsertEncounterBody } from "@/api/encounters";
import { SignInEnded } from "@/auth/signInEnded";
import type { ScheduleEncounterBody } from "@/api/scheduledVisit";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import { ENCOUNTER_ID_CONCEPT, PATIENT_ID_CONCEPT, readObs } from "@/constants/tanuhConcepts";
import { buildObservations, sameAnswer, type Answers, type ReadAnswers } from "@/forms/engine/answers";
import type { ElementDef, FormDef } from "@/forms/engine/formDef";
import { allElements } from "@/forms/engine/formDef";
import type { FormView } from "@/forms/engine/formState";
import { isVisible, statusKey } from "@/forms/engine/ruleRunner";
import {
  BREAST_VISITS,
  CASE_OBS,
  CASE_OPEN,
  FORM_DRAFT,
  FORM_STATUS_OBS,
  FORM_SUBMITTED,
  answersScreening,
  begunBy,
  discardedReference,
  formReference,
  isDiscarded,
  isFormReference,
  type ClinicianFormKey,
} from "./breastConcepts";
import { formVisitFor, isEmptied, nextReferralAt, savedStatus } from "./breastList";
import { GROUND_TRUTH_INPUTS, IMAGING_OBS, followUpPending, groundTruth, imagingChanges, markedComplete, newlyAdvisesBiopsy, type Observations } from "./imaging";
import { closedQuestions, hiddenResults, leavingOf, type Leaving } from "./leaving";
import { asSaved, crossed, sameObservations, stillHolds, type Sent } from "./lostReply";
import { sameVersion } from "./version";
import { bookedVisitFor } from "./womanCase";

export interface SubmitInput {
  formKey: ClinicianFormKey;
  /**
   * PE-317. "draft" keeps unfinished work in Avni, where a colleague can carry on with it; "submit"
   * says the form is done. A form once submitted stays submitted, whichever button saves it later.
   */
  mode: "draft" | "submit";
  form: FormDef;
  view: FormView;
  subject: SubjectApiResponse;
  screening: EncounterApiResponse;
  /** Her screenings as the page holds them: they say which of her visits answer this one (breastList.ts, formVisitFor). */
  screenings: readonly EncounterApiResponse[];
  /** The saved visit of this form as the page holds it, null when there was none. A booked one is looked for when the form is saved. */
  existing: EncounterApiResponse | null;
  /** The woman's visits of this form's type, for numbering. */
  siblings: EncounterApiResponse[];
  /** Submitting the assessment books no Clinician Assessment: she has one, booked or saved, or it was called off. */
  openClinicianVisit: boolean;
  /** The saved Imaging & reports of the case as the page holds it: what a review is made on. */
  imagingVisit: EncounterApiResponse | null;
  /** The places the form's Location questions offer: their names by uuid. */
  places: ReadonlyMap<string, string>;
  /** The saved visit's answers as they were read, and which questions were not read in full. */
  loaded: ReadAnswers;
  /** Those answers as the form's rules show them today; null for a form never saved. */
  saved: FormView | null;
  /** The clinician's word on what the submit would otherwise have asked about (SubmitResult, leaving). */
  leaving?: "remove" | "keep";
  now: Date;
  /** The signed-in username, as Avni writes it on a save. */
  me: string;
  /** What an earlier try sent and got no answer to: Avni may hold it. */
  unsure?: Sent;
}

export interface SubmitDeps {
  create: (body: UpsertEncounterBody) => Promise<EncounterApiResponse>;
  patch: (uuid: string, body: PatchEncounterBody) => Promise<EncounterApiResponse>;
  /** Read from Avni now: her visits of one form, saved or booked, deleted ones left out. */
  visitsNow: (of: ClinicianFormKey) => Promise<EncounterApiResponse[]>;
  schedule: (visit: ScheduleEncounterBody) => Promise<void>;
  /**
   * Resolves once somebody else's save that Avni was writing at the same moment has come to its end. Avni reads a visit,
   * changes it and writes all of it back, so the later of two such saves undoes the other, after both were answered.
   */
  settled: () => Promise<void>;
  /**
   * Called with what is about to go, in place of anything an earlier try sent. The page keeps it for as long as a result
   * says `unsure`. False when it may not go any more: the page has read the case afresh since, and would take this save
   * for somebody else's.
   */
  onSending?: (sent: Sent) => boolean | void;
  /** An earlier try had reached Avni after all: the page works from this version from now on, and says how it reads. */
  adopt: (visit: EncounterApiResponse) => Pick<SubmitInput, "loaded" | "saved">;
  /** Called with the clinician review once it says the case is open again: its last change is the app's own. */
  onReopened?: (review: EncounterApiResponse) => void;
  /** Called once the form is in Avni: drop the draft, refresh the lists. */
  onSaved: () => void;
}

export type SubmitResult =
  /**
   * `draft`: the form as Avni holds it after an automatic save. `arrived`: an automatic save found that a submit whose
   * answer was lost is in; nothing was written over it, and the page should reload.
   */
  | { ok: true; warning: string | null; draft?: EncounterApiResponse; arrived?: true }
  /**
   * `stale`: Avni holds a submission the page did not know of; the page should reload. `why`: that in a clause of its
   * own, for a page that stays as it is. `instead`: what Avni holds then, null when the form is gone. `sameMoment`: this
   * save went, and somebody else's was written at the same moment, which can have undone earlier ones of this page too.
   * `imagingNow`: the imaging results changed under a review; the page should show these, and leave the review as it is
   * typed. `leaving`:
   * nothing was sent, because these would go off the case; the page asks, and submits again with the answer. `retry`:
   * Avni was not reached, had a fault or was too busy, so the same save may go again by itself; any other it would only
   * refuse again.
   * `unsure`: what was sent last may be in Avni, or get there yet.
   */
  | {
      ok: false;
      message: string;
      stale?: true;
      why?: string;
      instead?: EncounterApiResponse | null;
      sameMoment?: true;
      imagingNow?: EncounterApiResponse | null;
      leaving?: Leaving;
      retry?: true;
      unsure?: true;
    };

export type Submission =
  | { kind: "create"; body: UpsertEncounterBody }
  | { kind: "patch"; uuid: string; body: PatchEncounterBody };

const isLocation = (e: ElementDef): boolean => e.concept.dataType === "Location";

/** The questions that have the same answer on the screen as was read. A hospital goes by its name: the screen may hold the id it was picked by. */
const unchangedFrom =
  ({ view, places }: SubmitInput, read: Answers) =>
  ({ concept: { uuid } }: ElementDef): boolean => {
    const now = view.answers[uuid];
    return sameAnswer(places.get(String(now)) ?? now, read[uuid]);
  };

/**
 * A question whose saved answer the app did not read in full (a record field or an option the form does not know, a
 * kind of value the app does not handle) is left exactly as Avni has it, unless the clinician changed it here.
 */
const untouchable =
  (input: SubmitInput) =>
  (e: ElementDef): boolean =>
    input.loaded.unmapped.has(e.concept.uuid) && unchangedFrom(input, input.loaded.answers)(e);

/** A question no save clears: such a one, a Location, and one whose rule failed. */
const neverCleared =
  (input: SubmitInput) =>
  (e: ElementDef): boolean =>
    isLocation(e) || untouchable(input)(e) || !!input.view.statuses.get(statusKey(e.uuid))?.failed;

/** The form was submitted before this save, as against never saved or saved only as a draft. */
export function wasSubmitted(input: Pick<SubmitInput, "existing" | "formKey">): boolean {
  const { existing } = input;
  return !!existing?.["Encounter date time"] && savedStatus(existing, FORM_STATUS_OBS[input.formKey]) === "submitted";
}

const answersOf = (visit: EncounterApiResponse | null): Observations => visit?.observations ?? {};

/**
 * Whether saving Imaging & reports opens a case somebody marked complete: when it changes a result the review was made
 * on, and when a biopsy or a recall is pending before or after it. Either way a clinician looks at the final diagnosis
 * again; without this a malignant result could be typed into a completed case and stay there.
 */
function imagingReopens(before: Observations, after: Observations, review: Observations): boolean {
  if (!markedComplete(review)) return false;
  return imagingChanges(before, after).length > 0 || followUpPending(before, review) || followUpPending(after, review);
}

/** The same for a change to the review itself, also when it comes to advise a biopsy with an earlier result on file: nothing is awaited then. */
function reviewReopens(before: Observations, after: Observations, imaging: Observations): boolean {
  if (!markedComplete(before)) return false;
  return newlyAdvisesBiopsy(before, after) || followUpPending(imaging, before) || followUpPending(imaging, after);
}

/**
 * The questions an update says nothing of, so Avni keeps what it has. Nobody pressed a button for a draft: it sends only
 * what was changed since Avni was read, and leaves a result or a file whose question is hidden now until the form is
 * submitted, when the clinician is asked. A submit leaves the answers she was asked about and chose to keep.
 */
function leftOut(input: SubmitInput): (e: ElementDef) => boolean {
  const { form, view, saved } = input;
  if (input.mode === "draft") {
    const results = hiddenResults(form, view);
    const [shown, held] = [(saved ?? input.loaded).answers, saved?.kept ?? {}].map((read) => unchangedFrom(input, read));
    // An answer whose question the saved form hides is in Avni as well, and shown here again it can be cleared.
    const shownAgain = (e: ElementDef) => !!saved && !isVisible(saved.statuses, e) && isVisible(view.statuses, e);
    return (e) => (shownAgain(e) ? held(e) : shown(e)) || results.includes(e);
  }
  const kept = input.leaving === "keep" ? closedQuestions(form, view, saved) : [];
  return (e) => kept.includes(e);
}

export function buildSubmission(input: SubmitInput): Submission {
  const visit = BREAST_VISITS[input.formKey];
  const { existing, form, view } = input;
  const submitted = existing?.["Encounter date time"] ?? null;
  const before = answersOf(existing);
  const questions = allElements(form).filter((e) => !e.parentUuid);
  const observations = buildObservations(form, (element, row) => isVisible(view.statuses, element, row), view.answers);
  const notRead = untouchable(input);
  for (const e of questions) {
    // A Location is stored as an address uuid. A value that is not one of the listed places is the
    // name Avni displayed for the saved answer, and is never sent.
    const notAPlace = isLocation(e) && !input.places.has(String(observations[e.concept.name]));
    if (notAPlace || notRead(e)) delete observations[e.concept.name];
  }
  const encounterId =
    (submitted ? readObs<string>(existing?.observations ?? {}, ENCOUNTER_ID_CONCEPT) : undefined) ??
    computeNextEncounterId(
      readObs<string>(input.subject.observations ?? {}, PATIENT_ID_CONCEPT),
      visit.idCode,
      input.siblings,
      existing?.ID ?? "",
    );
  if (encounterId) observations[ENCOUNTER_ID_CONCEPT.name] = encounterId;
  // What the app itself records on the form. These are hidden questions, so nothing above sent or cleared them.
  observations[FORM_STATUS_OBS[input.formKey]] = input.mode === "submit" || wasSubmitted(input) ? FORM_SUBMITTED : FORM_DRAFT;
  // The ground truth is worked out from the imaging answers on every save, so it never lags them,
  // unless one of them is a saved answer the app could not read: that answer is not sent, so the
  // outcome cannot be worked out here, and the saved one is left as Avni has it.
  const unreadInput = questions.some((e) => GROUND_TRUTH_INPUTS.includes(e.concept.name) && notRead(e));
  if (input.formKey === "imaging" && !unreadInput) {
    const outcome = groundTruth(observations);
    if (outcome) observations[IMAGING_OBS.groundTruth] = outcome;
    else if (before[IMAGING_OBS.groundTruth] != null) observations[IMAGING_OBS.groundTruth] = null;
  }

  if (!existing) {
    return {
      kind: "create",
      body: {
        "Encounter type": visit.name,
        "Subject ID": input.subject.ID,
        "Encounter date time": input.now.toISOString(),
        // The create is keyed on this, so a retry after a lost reply updates the same visit.
        "External ID": formReference(input.formKey, input.screening.ID),
        observations,
      },
    };
  }
  // A partial update: Avni keeps every answer this body does not name (a question since removed
  // from the form, anything filled elsewhere) and the visit's schedule dates. A question of the
  // form that is now hidden or emptied is sent as null, which removes its saved answer — except
  // those no save clears. One that Avni has no answer to is not named: a colleague may be giving it one just now.
  const unsaid = leftOut(input);
  const uncleared = neverCleared(input);
  for (const e of questions) {
    if (unsaid(e)) delete observations[e.concept.name];
    else if (!(e.concept.name in observations) && before[e.concept.name] != null && !uncleared(e)) observations[e.concept.name] = null;
  }
  // The same holds for what the app itself writes. Should a colleague submit the form in the moment a draft goes, it
  // stays submitted, with the outcome of what they entered.
  if (input.mode === "draft") {
    for (const name of [ENCOUNTER_ID_CONCEPT.name, FORM_STATUS_OBS[input.formKey], IMAGING_OBS.groundTruth]) {
      if (sameObservations({ [name]: before[name] }, { [name]: observations[name] })) delete observations[name];
    }
  }
  // The case's status is kept on the review, so a review that opens the case again says so in the same save.
  if (input.formKey === "clinician" && reviewReopens(before, { ...before, ...observations }, answersOf(input.imagingVisit))) {
    observations[CASE_OBS.status] = CASE_OPEN;
  }
  // A visit booked first has no reference, one saved for a screening that is gone since names that one, and a discarded
  // draft that somebody filled in since is still marked as such: it is given one now, to say which of her screenings it
  // answers. A reference the app did not write is left alone.
  const reference = existing["External ID"];
  const named = !!reference && !isDiscarded(reference) && (!isFormReference(reference) || answersScreening(reference, input.screening.ID));
  // A review is dated when it is submitted: before that it is a clinician's own draft, and no visit has taken place.
  const reviewed = input.formKey === "clinician" && input.mode === "submit" && !wasSubmitted(input);
  return {
    kind: "patch",
    uuid: existing.ID,
    body: {
      "Encounter type": visit.name,
      "Encounter date time": submitted && !reviewed ? submitted : input.now.toISOString(),
      ...(named ? {} : { "External ID": `${formReference(input.formKey, input.screening.ID)}-${existing.ID}` }),
      observations,
    },
  };
}

/**
 * Takes every answer off a form but its number and status, and marks it as no case's form any more (discard.ts).
 * `status`: said only of one that may have been submitted meanwhile.
 */
export function emptying(formKey: ClinicianFormKey, visit: EncounterApiResponse, status?: typeof FORM_DRAFT): PatchEncounterBody {
  const left: string[] = [ENCOUNTER_ID_CONCEPT.name, FORM_STATUS_OBS[formKey]];
  const names = Object.keys(answersOf(visit)).filter((name) => !left.includes(name));
  return {
    "Encounter type": BREAST_VISITS[formKey].name,
    "External ID": discardedReference(visit.ID),
    observations: { ...Object.fromEntries(names.map((name) => [name, null])), ...(status && { [FORM_STATUS_OBS[formKey]]: status }) },
  };
}

/**
 * A form was saved in the moment it was discarded, and `visit` is what came of both. The rest of the answers would count
 * as her form (breastList.ts, isEmptied), so they go too. If that fails, they stay in sight.
 */
export const emptyAgain = async (formKey: ClinicianFormKey, visit: EncounterApiResponse, patch: SubmitDeps["patch"]): Promise<void> =>
  void (await patch(visit.ID, emptying(formKey, visit, FORM_DRAFT)).catch(() => null));

const statusOf = (err: unknown): number | undefined => (err as { response?: { status?: number } } | null)?.response?.status;

/** No answer came to a save that had left, or one that does not say whether it went in: a fault at Avni's end, or a gateway that stopped waiting. */
export function noAnswer(err: unknown): boolean {
  const status = statusOf(err);
  return status === undefined ? !!(err as { isAxiosError?: boolean } | null)?.isAxiosError : status >= 500 || status === 408;
}

/** A refusal that comes as a web page is not Avni's own: it says nothing of what the account may do, and it passes. */
export function turnedAway(err: unknown): boolean {
  const { status, data } = (err as { response?: { status?: number; data?: unknown } } | null)?.response ?? {};
  return status === 429 || (status === 403 && typeof data === "string" && data.trimStart().startsWith("<"));
}
export const TURNED_AWAY = "Avni is refusing requests from this site for a moment.";

/** What the browser, or the sign-in client renewing its token, says when there is no connection. The save has not left then. */
const NOT_CONNECTED = /network ?error|failed to fetch|load failed/i;

function failure(err: unknown): string {
  const e = err as { isAxiosError?: boolean; response?: { status?: number; data?: unknown }; message?: string };
  if (!e?.response && (e?.isAxiosError || NOT_CONNECTED.test(e?.message ?? ""))) {
    return "No connection: the form was not saved. Your changes are kept in this browser; try again.";
  }
  if (err instanceof SignInEnded || e?.response?.status === 401) {
    // The header's Sign out clears every draft; a reload goes to the sign-in form and keeps them.
    return "Your sign-in has ended and the form was not saved. Reload this page and sign in again: your changes are kept in this browser and come back, unless someone else saves this form first. Do not use Sign out: it deletes forms not yet saved.";
  }
  if (turnedAway(err)) return `The form was not saved: ${TURNED_AWAY} Your changes are kept in this browser; wait a minute, then try again.`;
  if (e?.response?.status === 403) {
    return "Your account is not allowed to save this form. Your changes are kept on this page; ask your programme coordinator to check your access.";
  }
  const data = e?.response?.data;
  const detail =
    typeof data === "string"
      ? data
      : ((data as { message?: string } | undefined)?.message ?? (data as { errorMessage?: string } | undefined)?.errorMessage);
  return `The form was not saved${detail ? `: ${detail}` : e?.message ? `: ${e.message}` : ""}. Your changes are kept on this page; try again.`;
}

const UNCONFIRMED: SubmitResult = {
  ok: false,
  retry: true,
  unsure: true,
  message:
    "We could not confirm the save, because the connection dropped. Your answers are kept in this browser. Try again once you are connected; nothing is saved twice.",
};

const NOT_SENT: SubmitResult = { ok: false, retry: true, message: "The case was read again before the form was sent, so it was not saved. Your answers are kept in this browser; try again." };

/** The result of a save that threw. `unsure`: an earlier try got no answer, and this one ended before anything of its own had gone. */
function failed(err: unknown, unsure: boolean): SubmitResult {
  const status = statusOf(err);
  const retry = status === undefined ? !(err instanceof SignInEnded) : noAnswer(err) || turnedAway(err);
  if (retry && unsure) return UNCONFIRMED;
  return { ok: false, message: failure(err), ...(retry && { retry }), ...(unsure && { unsure }) };
}

const SHOWN_NOW = "The page now shows what is saved.";
/** What somebody else's save at the same moment undid of a submit, in words: some of its answers, that it was submitted, or both. */
const UNDONE = {
  answers: `not all of your answers were saved. ${SHOWN_NOW}`,
  submit: "your submit did not stand and the form is a draft again. Check it, then submit it again.",
  both: `not all of your answers were saved and the form is a draft again. ${SHOWN_NOW}`,
};

/** How much of what a submit said is not on the form any more, going by Avni's `answer` to it as stillHolds does; null for nothing. */
function undoneOf(now: Observations, formKey: ClinicianFormKey, said: Observations, answer: Observations): keyof typeof UNDONE | null {
  const { [FORM_STATUS_OBS[formKey]]: status, ...answers } = said;
  const [submitted, all] = [{ [FORM_STATUS_OBS[formKey]]: status }, answers].map((part) => stillHolds(now, part, answer));
  if (submitted) return all ? null : "answers";
  return all ? "submit" : "both";
}

const OWN_LOGIN = "under your own login, in another window or on another computer";

/**
 * Why a save is refused: the form in Avni is another version than the one this page works from, `was`, and not one this
 * page saved, or it is another form. `undone`: the save went, and somebody else's at the same moment undid this much of it.
 */
function changedByAnother(
  now: EncounterApiResponse | null,
  was: EncounterApiResponse | null,
  me: string,
  undone?: keyof typeof UNDONE,
): Extract<SubmitResult, { ok: false }> {
  const [starter, by] = [begunBy(now), now?.audit?.["Last modified by"]];
  const replaced = `replaced by another one, begun ${starter === me ? OWN_LOGIN : `by ${starter || "someone else"}`},`;
  const saved = by === me ? `saved ${OWN_LOGIN},` : `saved by ${by || "someone else"}`;
  const why = `This form was ${!now ? "discarded or deleted" : was && now.ID !== was.ID ? replaced : saved}`;
  const lost = undone && now ? UNDONE[undone] : `your answers were not saved. ${SHOWN_NOW}`;
  const message = `${why} ${undone ? "in the same moment" : "after you opened this page"}, so ${lost}`;
  return { ok: false, stale: true, why, instead: now, message, ...(undone && { sameMoment: true }) };
}

/**
 * What the case page says when Mark case complete fails, and whether to reload the case. "Nothing was
 * changed" is said only when Avni answered with a refusal; with no answer, or a server error, the
 * change may have been saved, so the case is reloaded to show what Avni holds.
 */
export function completeFailure(err: unknown): { text: string; reload: boolean } {
  const status = statusOf(err);
  if (err instanceof SignInEnded || status === 401) {
    return {
      text: "Your sign-in has ended and the case was not marked complete. Reload this page and sign in again, then mark the case complete. Do not use Sign out: it deletes forms not yet saved.",
      reload: false,
    };
  }
  if (status && status < 500) {
    return { text: `The case could not be marked complete (error ${status}). Nothing was changed. Try again; if it fails again, report it.`, reload: false };
  }
  return {
    text: "The server did not confirm the change, so the case may have been marked complete. The page now shows what was saved; if the case is still open, try again.",
    reload: true,
  };
}

const NOT_REOPENED =
  "Saved. This case was marked complete, and your account is not allowed to open it again. Ask the clinician to check the final diagnosis against these results.";

/**
 * Opens a completed case again on its clinician review, before the imaging form that makes it necessary is saved. In
 * this order a write that fails leaves the case open or saves nothing; the other way round, a biopsy result could be
 * saved while the case closes over it. Returns false when the account may not edit the review: the form is saved all
 * the same, since staff who record imaging must not be stopped by it.
 */
async function reopenCase(review: EncounterApiResponse, deps: SubmitDeps): Promise<boolean> {
  try {
    const opened = await deps.patch(review.ID, { "Encounter type": BREAST_VISITS.clinician.name, observations: { [CASE_OBS.status]: CASE_OPEN } });
    deps.onReopened?.(opened);
    return true;
  } catch (err) {
    if (statusOf(err) === 403 && !turnedAway(err)) return false;
    throw err;
  }
}

interface Ending {
  /** The answers the save named. */
  said: Observations;
  /** Avni's answer to it, or null and the fault that came in its place. */
  reply: EncounterApiResponse | null;
  lost: unknown;
  /** The form as Avni had it. */
  before: EncounterApiResponse | null;
  me: string;
  readAgain: () => Promise<EncounterApiResponse | null>;
}

/** How a save ended, going by what Avni holds after it. */
async function endOf(sent: Sent, { said, reply, lost, before, me, readAgain }: Ending): Promise<{ saved: EncounterApiResponse } | { failure: SubmitResult }> {
  let now: EncounterApiResponse | null;
  try {
    now = await readAgain();
  } catch {
    return { failure: UNCONFIRMED };
  }
  if (!lost && !now) return { failure: UNCONFIRMED };
  if (lost && sameVersion(now, before)) return { failure: { ok: false, retry: true, unsure: true, message: failure(lost) } };
  // With no answer to go by, the whole form has to be as expected. Otherwise `crossed` looks at the rest of it.
  const mine = reply ? stillHolds(answersOf(now), said, answersOf(reply)) : sameObservations(answersOf(now), sent.observations);
  return now && mine ? { saved: now } : { failure: { ...changedByAnother(now, before, me), ...(reply && { sameMoment: true }) } };
}

/** How long that is waited for. Avni writes a visit in well under a second. */
const SAME_MOMENT_MS = 1500;
export const settled = (): Promise<void> => new Promise((done) => setTimeout(done, SAME_MOMENT_MS));

/** Why Avni refused a booking, where its own code for it can be said in words. */
const WHY_NOT_BOOKED: Record<string, string> = { notInThisUsersCatchment: "she lives outside your area in Avni" };

/** Books the Clinician Assessment that follows a submitted assessment, unless she has one. Returns what to say when that failed. */
export async function bookReview(
  { subject, screening, screenings, now }: Pick<SubmitInput, "subject" | "screening" | "screenings" | "now">,
  deps: Pick<SubmitDeps, "visitsNow" | "schedule">,
): Promise<string | null> {
  // Looked for again now, so that two colleagues submitting together book one visit, not two.
  // If the look fails the booking goes ahead: a visit too many can be cancelled, one too few is missed.
  const reviews = await deps.visitsNow("clinician").catch(() => []);
  if (reviews.some(isScheduled) || formVisitFor(screening, reviews, screenings)) return null;
  // As the form's visit-schedule rule does on the phone, in local time: due today, overdue after seven days.
  const earliest = startOfDay(now);
  try {
    await deps.schedule({
      encounterType: { name: BREAST_VISITS.clinician.name, uuid: BREAST_VISITS.clinician.uuid },
      subjectId: subject.ID,
      earliestVisitDateTime: earliest.toISOString(),
      maxVisitDateTime: endOfDay(addDays(earliest, 7)).toISOString(),
    });
    return null;
  } catch (err) {
    const said = err instanceof Error ? err.message : String(err);
    const why = err instanceof SignInEnded ? "your sign-in has ended" : (WHY_NOT_BOOKED[said] ?? said);
    return `The clinician visit could not be booked (${why}). The review can still be filled in here.`;
  }
}

/** What a submit reads beside its own form: a review is made on the imaging results, and a result can open a completed case again on its review. */
const READ_WITH: Partial<Record<ClinicianFormKey, ClinicianFormKey>> = { clinician: "imaging", imaging: "clinician" };

export async function submitClinicianForm(input: SubmitInput, deps: SubmitDeps): Promise<SubmitResult> {
  const { formKey, mode, screening, screenings, me } = input;
  // An earlier try got no answer, and it is not known yet whether it went in.
  let unsure = !!input.unsure;
  if (mode === "submit" && !input.leaving) {
    const leaving = leavingOf(input.form, input.view, input.saved, neverCleared(input));
    if (leaving) return { ok: false, message: "", leaving, ...(unsure && { unsure }) };
  }
  const opened = input.existing?.["Encounter date time"] ? input.existing : null;
  const answering = (visits: EncounterApiResponse[], shown = opened) => formVisitFor(screening, visits, screenings, shown?.ID);
  let base = input;
  // All of this is in Avni already, or a submit is that this automatic save must not write over.
  let [inAvni, arrived] = [false, false];
  let draft: EncounterApiResponse | null = null;
  let closesUnseen = false;
  try {
    const other = mode === "submit" ? READ_WITH[formKey] : undefined;
    const beside = other ? answering(await deps.visitsNow(other), other === "imaging" ? input.imagingVisit : null) : null;
    // A save would replace what somebody else saved to this form after the page was opened (another tab, a colleague),
    // so the form is read again first, and the save refused if it is another version, as the oral review does. That look
    // comes last, right before the save: what a colleague saves between the two is written over unseen.
    const visits = await deps.visitsNow(formKey);
    const current = answering(visits);
    if (!sameVersion(current, opened)) {
      if (!current || !input.unsure || !sameObservations(answersOf(current), input.unsure.observations)) return changedByAnother(current, opened, me);
      // The earlier try got there; only its answer was lost. What was typed since is built on it.
      inAvni = sameObservations(asSaved(input.existing, buildSubmission(input).body.observations, input.places), input.unsure.observations);
      arrived = mode === "draft" && savedStatus(current, FORM_STATUS_OBS[formKey]) === "submitted";
      base = { ...input, ...deps.adopt(current) };
      draft = current;
      unsure = false;
    }
    if (!inAvni && !arrived) {
      // A visit booked for this form is filled in, whether or not the page had seen it: a second visit would leave the
      // booked one open, and overdue in time. One that her other case has taken since, or that was cancelled, is not.
      const existing = current ?? bookedVisitFor(visits, nextReferralAt(screening, screenings));
      const submission = buildSubmission({ ...base, existing, siblings: visits });
      if (other === "imaging") {
        const changes = imagingChanges(answersOf(input.imagingVisit), answersOf(beside));
        if (changes.length) {
          const who = beside?.audit?.["Last modified by"];
          return {
            ok: false,
            imagingNow: beside,
            message: `Imaging & reports was changed${who ? ` by ${who}` : ""} after you opened this page: ${changes.join("; ")}. Your review was not saved. Check it against these results, then submit it again.`,
            ...(unsure && { unsure }),
          };
        }
      }
      const after = { ...answersOf(current), ...submission.body.observations };
      if (other === "clinician" && beside && imagingReopens(answersOf(current), after, answersOf(beside))) {
        // With something still pending the case reads as open anyway (imaging.ts, caseComplete).
        closesUnseen = !(await reopenCase(beside, deps)) && !followUpPending(after, answersOf(beside));
        const still = answering(await deps.visitsNow(formKey));
        if (!sameVersion(still, current)) return changedByAnother(still, current, me);
      }
      const sent: Sent = { answers: input.view.kept, observations: asSaved(existing, submission.body.observations, input.places) };
      if (deps.onSending?.(sent) === false) return NOT_SENT;
      unsure = false; // this save says all that the earlier one said
      let lost: unknown = null;
      let reply: EncounterApiResponse | null = null;
      try {
        reply = submission.kind === "create" ? await deps.create(submission.body) : await deps.patch(submission.uuid, submission.body);
      } catch (err) {
        if (!noAnswer(err)) throw err;
        lost = err;
      }
      // Somebody discarded or deleted the form in this same moment: the answers went to a visit that is no case's form now.
      // With anything on it that this save did not say, somebody has filled it in since: it is her form then, as it stands.
      const said = submission.body.observations;
      const ours = ([name, value]: [string, unknown]) => name in said && sameObservations({ [name]: value }, { [name]: sent.observations[name] });
      const others = (visit: EncounterApiResponse) => Object.fromEntries(Object.entries(answersOf(visit)).filter((answer) => !ours(answer)));
      const discarded = (visit: EncounterApiResponse) => !isDiscarded(current?.["External ID"]) && isEmptied({ ...visit, observations: others(visit) });
      /** The form as it is now, null when it is a discarded one: what this save said is taken off that again. */
      const stillAForm = async (now: EncounterApiResponse | null | undefined) => {
        if (!now || !discarded(now)) return now ?? null;
        await emptyAgain(formKey, now, deps.patch);
        return null;
      };
      if (reply?.Voided) return changedByAnother(null, current, me, "both");
      let seen: EncounterApiResponse | undefined;
      if (reply && discarded(reply)) {
        // The answer can have been long on its way, so the form is looked at again. One that cannot be read is left as it is.
        const { ID } = reply;
        const now = await deps.visitsNow(formKey).then((all) => stillAForm(all.find((v) => v.ID === ID)), () => null);
        if (!now) return changedByAnother(null, current, me, "both");
        seen = now;
      }
      // Avni is asked what it holds then. With no answer the save may be in all the same; with one, a save written at the
      // same moment may have undone it. The next automatic save also has to build on the version this one got, which the
      // answer to it does not say.
      await deps.settled();
      // It can have been discarded after this save, or Avni's answer to that was lost.
      const readAgain = async () => stillAForm(answering(await deps.visitsNow(formKey)));
      if (lost || mode === "draft") {
        const end = await endOf(sent, { said, reply, lost, before: current, me, readAgain });
        if ("failure" in end) return end.failure;
        // Avni holds both saves then. The page knows nothing of the other one's answers, and its next save would wipe them.
        if (mode === "draft" && crossed(answersOf(existing), answersOf(end.saved), said)) {
          deps.onSaved();
          // Most often this save was the later one, and nothing says whose the other was.
          const last = end.saved.audit?.["Last modified by"];
          return { ...changedByAnother(last === me ? { ...end.saved, audit: undefined } : end.saved, current, me), sameMoment: true };
        }
        draft = end.saved;
      } else {
        // A submit stands when all it said is on the form, that it was submitted among it, whatever else a colleague has
        // added. When Avni cannot be asked, what it said last stands: the look at a discarded form, or its answer to the
        // submit, which also stands when a form that was not there before is not listed.
        const now = await readAgain().catch(() => seen);
        if (now === null && current) return changedByAnother(null, current, me, "both");
        const undone = now && undoneOf(answersOf(now), formKey, said, answersOf(reply));
        if (undone) return changedByAnother(now, current, me, undone);
      }
    }
  } catch (err) {
    return failed(err, unsure);
  }
  deps.onSaved();
  // The Clinician Assessment is booked when the additional assessment is submitted, not at a draft.
  const books = formKey === "assessment" && (mode === "submit" || arrived) && !input.openClinicianVisit;
  const unbooked = books ? await bookReview(input, deps) : null;
  const warning = unbooked ? `Saved. ${unbooked}` : closesUnseen ? NOT_REOPENED : null;
  return { ok: true, warning, ...(arrived ? { arrived } : mode === "draft" && draft && { draft }) };
}
