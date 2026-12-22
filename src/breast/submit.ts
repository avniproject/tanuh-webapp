// Saving a clinician form to Avni: as a new visit on the woman, or as a change to a visit that
// exists (one booked and open, or one already submitted). The app runs the form's show/hide rules
// but not its decision or visit-schedule rules (Avni's web form response does not carry them), so
// the two things those rules do for these forms are done here, as the oral review already does:
// the Encounter ID, and booking the Clinician Assessment after the additional assessment.
import { addDays, endOfDay, startOfDay } from "date-fns";
import { computeNextEncounterId, type PatchEncounterBody, type UpsertEncounterBody } from "@/api/encounters";
import { SignInEnded } from "@/auth/signInEnded";
import type { ScheduleEncounterBody } from "@/api/scheduledVisit";
import type { EncounterApiResponse, SubjectApiResponse } from "@/api/types";
import { ENCOUNTER_ID_CONCEPT, PATIENT_ID_CONCEPT, readObs } from "@/constants/tanuhConcepts";
import { buildObservations, type Answers, type ReadAnswers } from "@/forms/engine/answers";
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
  formReference,
  type ClinicianFormKey,
} from "./breastConcepts";
import { savedStatus } from "./breastList";
import { GROUND_TRUTH_INPUTS, IMAGING_OBS, followUpPending, groundTruth, imagingChanges, markedComplete, type Observations } from "./imaging";
import { closedQuestions, hiddenResults, leavingOf, type Leaving } from "./leaving";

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
  /** The visit this save writes to: one already submitted, or one booked and open. Null creates one. */
  existing: EncounterApiResponse | null;
  /** The woman's visits of this form's type, for numbering. */
  siblings: EncounterApiResponse[];
  /** A Clinician Assessment already exists for her, booked or saved, so none needs booking. */
  openClinicianVisit: boolean;
  /** The saved Imaging & reports and Clinician review of the case, as the page holds them: an update to either can open a completed case again. */
  imagingVisit: EncounterApiResponse | null;
  reviewVisit: EncounterApiResponse | null;
  /** The uuids of the places the form's Location questions offer. */
  placeUuids: ReadonlySet<string>;
  /** The saved visit's answers as they were read, and which questions were not read in full. */
  loaded: ReadAnswers;
  /** Those answers as the form's rules show them today; null for a form never saved. */
  saved: FormView | null;
  /** The clinician's word on what the submit would otherwise have asked about (SubmitResult, leaving). */
  leaving?: "remove" | "keep";
  now: Date;
}

export interface SubmitDeps {
  create: (body: UpsertEncounterBody) => Promise<EncounterApiResponse>;
  patch: (uuid: string, body: PatchEncounterBody) => Promise<EncounterApiResponse>;
  /** Read from Avni now: the saved visit of this form that answers the screening, if any. */
  findSubmitted: () => Promise<EncounterApiResponse | null>;
  /** Read from Avni now: a visit of this form that is booked and still open, if any. */
  findBooked: () => Promise<EncounterApiResponse | null>;
  /** Read from Avni now: the saved Imaging & reports of this screening, if any. */
  imagingNow: () => Promise<EncounterApiResponse | null>;
  /** Read from Avni now: whether a Clinician Assessment is booked or saved for this screening. */
  clinicianVisitExists: () => Promise<boolean>;
  schedule: (visit: ScheduleEncounterBody) => Promise<void>;
  /** Called with the clinician review once it says the case is open again: its last change is the app's own. */
  onReopened?: (review: EncounterApiResponse) => void;
  /** Called once the form is in Avni: drop the draft, refresh the lists. */
  onSaved: () => void;
}

export type SubmitResult =
  | { ok: true; warning: string | null }
  /**
   * `stale`: Avni holds a submission the page did not know of; the page should reload. `imagingNow`: the imaging
   * results changed under a review; the page should show these, and leave the review as it is typed. `leaving`: nothing
   * was sent, because these would go off the case; the page asks, and submits again with the answer.
   */
  | { ok: false; message: string; stale?: boolean; imagingNow?: EncounterApiResponse | null; leaving?: Leaving };

export type Submission =
  | { kind: "create"; body: UpsertEncounterBody }
  | { kind: "patch"; uuid: string; body: PatchEncounterBody };

const isLocation = (e: ElementDef): boolean => e.concept.dataType === "Location";

const sameAs =
  (a: Answers, b: Answers) =>
  (e: ElementDef): boolean =>
    JSON.stringify(a[e.concept.uuid] ?? null) === JSON.stringify(b[e.concept.uuid] ?? null);

/**
 * A question whose saved answer the app did not read in full (a record field or an option the form does not know, a
 * kind of value the app does not handle) is left exactly as Avni has it, unless the clinician changed it here.
 */
const untouchable =
  ({ view, loaded }: SubmitInput) =>
  (e: ElementDef): boolean =>
    loaded.unmapped.has(e.concept.uuid) && sameAs(view.answers, loaded.answers)(e);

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

/** Whether a biopsy or a recall was pending before this save, and whether one is after it. Only two of the forms can change that. */
function followUp(input: SubmitInput, saved: Observations): { before: boolean; after: boolean } {
  const imaging = input.imagingVisit?.observations ?? {};
  const review = input.reviewVisit?.observations ?? {};
  return {
    before: followUpPending(imaging, review),
    after: followUpPending(
      input.formKey === "imaging" ? { ...imaging, ...saved } : imaging,
      input.formKey === "clinician" ? { ...review, ...saved } : review,
    ),
  };
}

/**
 * Whether this save opens a case somebody marked complete. It does when it leaves a biopsy or a recall pending,
 * and also when it settles one: otherwise the case would close itself the moment a biopsy result is typed,
 * before a clinician has looked at the diagnosis again.
 */
function reopensCase(input: SubmitInput, saved: Observations): boolean {
  if (input.formKey === "assessment" || !markedComplete(input.reviewVisit?.observations ?? {})) return false;
  const { before, after } = followUp(input, saved);
  return before || after;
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
    const unchanged = sameAs(view.answers, (saved ?? input.loaded).answers);
    return (e) => unchanged(e) || results.includes(e);
  }
  const kept = input.leaving === "keep" ? closedQuestions(form, view, saved) : [];
  return (e) => kept.includes(e);
}

export function buildSubmission(input: SubmitInput): Submission {
  const visit = BREAST_VISITS[input.formKey];
  const { existing, form, view } = input;
  const submitted = existing?.["Encounter date time"] ?? null;
  const questions = allElements(form).filter((e) => !e.parentUuid);
  const observations = buildObservations(form, (element, row) => isVisible(view.statuses, element, row), view.answers);
  const notRead = untouchable(input);
  for (const e of questions) {
    // A Location is stored as an address uuid. A value that is not one of the listed places is the
    // name Avni displayed for the saved answer, and is never sent.
    const notAPlace = isLocation(e) && !input.placeUuids.has(String(observations[e.concept.name]));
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
    else if (existing) observations[IMAGING_OBS.groundTruth] = null;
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
  // those no save clears.
  const unsaid = leftOut(input);
  const uncleared = neverCleared(input);
  for (const e of questions) {
    if (unsaid(e)) delete observations[e.concept.name];
    else if (!(e.concept.name in observations) && !uncleared(e)) observations[e.concept.name] = null;
  }
  // The case's status is kept on the review, so a review that opens the case again says so in the same save.
  if (input.formKey === "clinician" && reopensCase(input, observations)) observations[CASE_OBS.status] = CASE_OPEN;
  return {
    kind: "patch",
    uuid: existing.ID,
    body: {
      "Encounter type": visit.name,
      "Encounter date time": submitted ?? input.now.toISOString(),
      // A visit booked first has no reference, so it is given one now: it says which of her screenings it answers.
      ...(existing["External ID"] ? {} : { "External ID": `${formReference(input.formKey, input.screening.ID)}-${existing.ID}` }),
      observations,
    },
  };
}

function failure(err: unknown): string {
  const e = err as { isAxiosError?: boolean; response?: { status?: number; data?: unknown }; message?: string };
  if (e?.isAxiosError && !e.response) return "No connection: the form was not saved. Your changes are kept in this browser; try again.";
  if (err instanceof SignInEnded || e?.response?.status === 401) {
    // The header's Sign out clears every draft; a reload goes to the sign-in form and keeps them.
    return "Your sign-in has ended and the form was not saved. Reload this page and sign in again: your changes are kept in this browser and come back, unless someone else saves this form first. Do not use Sign out: it deletes forms not yet saved.";
  }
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

/**
 * What the case page says when Mark case complete fails, and whether to reload the case. "Nothing was
 * changed" is said only when Avni answered with a refusal; with no answer, or a server error, the
 * change may have been saved, so the case is reloaded to show what Avni holds.
 */
export function completeFailure(err: unknown): { text: string; reload: boolean } {
  const status = (err as { response?: { status?: number } })?.response?.status;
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
  "Saved. This case was marked complete, and your account is not allowed to open it again. Ask the clinician to check the final diagnosis against the biopsy result.";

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
    if ((err as { response?: { status?: number } })?.response?.status === 403) return false;
    throw err;
  }
}

export async function submitClinicianForm(input: SubmitInput, deps: SubmitDeps): Promise<SubmitResult> {
  if (input.mode === "submit" && !input.leaving) {
    const leaving = leavingOf(input.form, input.view, input.saved, neverCleared(input));
    if (leaving) return { ok: false, message: "", leaving };
  }
  let submission = buildSubmission(input);
  let closesUnseen = false;
  try {
    // A create is keyed on the screening, so it would replace a submission made after this page
    // was opened (another tab, a colleague). Look first, and refuse, as the oral review does.
    if (submission.kind === "create" && (await deps.findSubmitted())) {
      return {
        ok: false,
        stale: true,
        message:
          "This form was saved by someone else, or in another tab, after you opened this page. Your answers were not saved and are no longer shown. The page now shows the saved form; enter your changes again.",
      };
    }
    // An update would overwrite what a colleague saved to the same form after this page was opened.
    // That includes a booked visit, which is how the Clinician Assessment starts: once a colleague has
    // saved it, it is the saved visit and its last change is newer than the booked one this page holds.
    if (submission.kind === "patch" && input.existing) {
      const current = await deps.findSubmitted();
      const then = input.existing.audit?.["Last modified at"];
      const now = current?.audit?.["Last modified at"];
      if (current && then && now && then !== now) {
        const who = current.audit?.["Last modified by"];
        return {
          ok: false,
          stale: true,
          message: `This form was changed${who ? ` by ${who}` : ""} after you opened this page. Nothing was saved. The page now shows what is saved; make your change again.`,
        };
      }
    }
    // A visit of this form booked since the page was opened (a colleague submitted the Additional
    // assessment meanwhile) is filled in, as it would have been had the page seen it: a second visit
    // would leave the booked one open, and overdue in time.
    if (submission.kind === "create") {
      const booked = await deps.findBooked();
      if (booked) submission = buildSubmission({ ...input, existing: booked });
    }
    // A review is made on the imaging results this page shows, so they are read again before it is submitted.
    if (input.formKey === "clinician" && input.mode === "submit") {
      const imagingNow = await deps.imagingNow();
      const changes = imagingChanges(input.imagingVisit?.observations ?? {}, imagingNow?.observations ?? {});
      if (changes.length) {
        const who = imagingNow?.audit?.["Last modified by"];
        return {
          ok: false,
          imagingNow,
          message: `Imaging & reports was changed${who ? ` by ${who}` : ""} after you opened this page: ${changes.join("; ")}. Your review was not saved. Check it against these results, then submit it again.`,
        };
      }
    }
    if (input.formKey === "imaging" && input.reviewVisit && reopensCase(input, submission.body.observations)) {
      const opened = await reopenCase(input.reviewVisit, deps);
      // With something still pending the case reads as open anyway (imaging.ts, caseComplete).
      closesUnseen = !opened && !followUp(input, submission.body.observations).after;
    }
    if (submission.kind === "create") await deps.create(submission.body);
    else await deps.patch(submission.uuid, submission.body);
  } catch (err) {
    return { ok: false, message: failure(err) };
  }
  deps.onSaved();
  // The Clinician Assessment is booked when the additional assessment is first submitted, not at a draft.
  const firstAssessment = input.formKey === "assessment" && input.mode === "submit" && !wasSubmitted(input);
  if (!firstAssessment || input.openClinicianVisit) return { ok: true, warning: closesUnseen ? NOT_REOPENED : null };
  // Looked for again now, so that two colleagues submitting together book one visit, not two.
  // If the look fails the booking goes ahead: a visit too many can be cancelled, one too few is missed.
  if (await deps.clinicianVisitExists().catch(() => false)) return { ok: true, warning: null };
  // As the form's visit-schedule rule does on the phone, in local time: due today, overdue after seven days.
  const earliest = startOfDay(input.now);
  try {
    await deps.schedule({
      encounterType: { name: BREAST_VISITS.clinician.name, uuid: BREAST_VISITS.clinician.uuid },
      subjectId: input.subject.ID,
      earliestVisitDateTime: earliest.toISOString(),
      maxVisitDateTime: endOfDay(addDays(earliest, 7)).toISOString(),
    });
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return {
      ok: true,
      warning: `Saved. The clinician assessment visit could not be scheduled (${why}); it can still be filled in here.`,
    };
  }
  return { ok: true, warning: null };
}
