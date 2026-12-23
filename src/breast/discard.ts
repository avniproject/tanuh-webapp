// Taking back what was entered on a form. Changes to a submitted form are only in this browser, so forgetting them there
// is enough (caseSaves.ts), unless an update with them got no answer: that is looked for first. A draft is in Avni too,
// where a clinician's account may not delete a visit: its answers are taken off, and its External ID says from then on
// that it is no case's form (breastList.ts, isEmptied). The empty visit stays on her record, marked as a draft, until
// somebody with that right deletes it.
import type { EncounterApiResponse } from "@/api/types";
import { SIGN_IN_ENDED, signInEnded } from "@/auth/signInEnded";
import { lastSaved, onDate } from "./audit";
import { CLINICIAN_FORMS, FORM_STATUS_OBS, type ClinicianFormKey } from "./breastConcepts";
import { formVisitFor, isEmptied, savedStatus } from "./breastList";
import { sameObservations } from "./lostReply";
import { TURNED_AWAY, emptyAgain, emptying, noAnswer, turnedAway, type SubmitDeps, type SubmitInput } from "./submit";
import { sameVersion } from "./version";

export interface DiscardInput extends Pick<SubmitInput, "formKey" | "screening" | "screenings" | "me" | "unsure"> {
  /** The form in Avni as the page holds it; null when none is known of. */
  saved: EncounterApiResponse | null;
}

/** `stale`: Avni holds something the page did not know of; the page should reload. `warning`: what it did besides. */
export type DiscardResult = { ok: true; warning?: string } | { ok: false; message: string; stale?: true };

function whyNot(err: unknown): string {
  if (signInEnded(err)) return SIGN_IN_ENDED;
  const status = (err as { response?: { status?: number } } | null)?.response?.status;
  if (!status) return "The draft could not be discarded. Check your connection, then try again.";
  if (turnedAway(err)) return `The draft could not be discarded: ${TURNED_AWAY} Wait a minute, then try again.`;
  if (status === 403) return "Your account is not allowed to change this form, so the draft was not discarded.";
  return `The draft could not be discarded (error ${status}). Try again; if it fails again, report it.`;
}

const UNCONFIRMED = "We could not confirm that the draft was discarded, because the connection dropped. Once you are connected, press Discard draft again.";

const byWhom = (visit: EncounterApiResponse, me: string): string => {
  const by = visit.audit?.["Last modified by"];
  return by === me ? "under your own login" : `by ${by || "someone else"}`;
};

/**
 * Whether the changes to a submitted form are only in this browser after an update that got no answer, so that they may
 * be forgotten there. If not, the page has to say so, and show what is saved.
 */
export async function discardChanges(
  { formKey, screening, screenings, saved, me, unsure }: DiscardInput,
  { visitsNow }: Pick<SubmitDeps, "visitsNow">,
): Promise<DiscardResult> {
  let now: EncounterApiResponse | null;
  try {
    now = formVisitFor(screening, await visitsNow(formKey), screenings);
  } catch (err) {
    return {
      ok: false,
      message: signInEnded(err)
        ? SIGN_IN_ENDED
        : "Your changes were not discarded: your update may have been saved, and Avni could not be asked. Check your connection, then try again.",
    };
  }
  if (sameVersion(now, saved)) return { ok: true };
  if (now && unsure && sameObservations(now.observations ?? {}, unsure.observations)) {
    return {
      ok: false,
      stale: true,
      message: "Your update had been saved after all, so what was in it is in Avni. The page now shows what is saved: to take an answer back, correct it and press Update.",
    };
  }
  const how = now ? `saved ${byWhom(now, me)} after you opened this page, and your update may be in it` : "deleted after you opened this page";
  return { ok: false, stale: true, message: `This form was ${how}. The page now shows what is saved.` };
}

export async function discardDraft(
  { formKey, screening, screenings, saved, me, unsure }: DiscardInput,
  { patch, visitsNow }: Pick<SubmitDeps, "patch" | "visitsNow">,
): Promise<DiscardResult> {
  const now = async () => formVisitFor(screening, await visitsNow(formKey), screenings, saved?.ID);
  let draft = saved?.ID;
  let left = false;
  try {
    const current = await now();
    if (!current) return { ok: true };
    draft = current.ID;
    const answers = current.observations ?? {};
    const submitted = savedStatus(current, FORM_STATUS_OBS[formKey]) === "submitted";
    const known = sameVersion(current, saved) || (!!unsure && sameObservations(answers, unsure.observations));
    if (submitted || !known) {
      const how = `${submitted ? "submitted" : "saved"} ${byWhom(current, me)}`;
      return { ok: false, stale: true, message: `This form was ${how} after you opened this page, so the draft was not discarded. The page now shows what is saved.` };
    }
    left = true;
    const gone = await patch(current.ID, emptying(formKey, current));
    if (!isEmptied(gone)) {
      // Somebody's save came in between. The answer can have been long on its way, so that goes only while the form still reads like it.
      const still = await visitsNow(formKey).then((visits) => visits.find((v) => v.ID === gone.ID), () => null);
      if (still && sameObservations(still.observations ?? {}, gone.observations ?? {})) await emptyAgain(formKey, still, patch);
    }
    if (savedStatus(gone, FORM_STATUS_OBS[formKey]) !== "submitted") return { ok: true };
    return { ok: true, warning: "Somebody submitted it in the same moment. If their answers are to stand, they have to submit the form again." };
  } catch (err) {
    // It may have gone in all the same. Another draft of the case may be its form then.
    const gone = await now().then((visit) => !visit || (!!draft && visit.ID !== draft), () => null);
    if (gone) return { ok: true };
    return { ok: false, message: gone === null && left && noAnswer(err) ? UNCONFIRMED : whyNot(err) };
  }
}

export interface DiscardQuestion {
  title: string;
  text: string[];
  button: string;
}

/**
 * What is asked first. `saved`: the form as Avni holds it, null for one that is only in this browser. `behind`: the form
 * the case shows once that one is gone, or null (womanCase.ts, formBehind).
 */
export function discardQuestion(
  form: ClinicianFormKey,
  { status, saved, behind, caseId, me }: { status: "draft" | "submitted"; saved: EncounterApiResponse | null; behind: EncounterApiResponse | null; caseId: string | null; me: string },
): DiscardQuestion {
  const { title } = CLINICIAN_FORMS[form];
  const audit = saved?.audit ?? {};
  const [starter, changer] = [audit["Created by"], audit["Last modified by"]];
  if (status === "submitted") {
    return {
      title: `Discard your changes to ${title}?`,
      text: [`The form goes back to what is saved in Avni${lastSaved(saved)}. What you have changed on this computer since then is deleted.`],
      button: "Discard changes",
    };
  }
  const draft = { title: `Discard this draft of ${title}?`, button: "Discard draft" };
  if (!saved) return { ...draft, text: ["Your answers are only in this browser, and are deleted from it. Nothing changes in Avni."] };
  // Avni names who made a visit and who changed it last, and nobody in between.
  const others = [
    starter && starter !== me && `started by ${starter}${onDate(audit["Created at"])}`,
    changer && changer !== me && `last saved by ${changer}${onDate(audit["Last modified at"])}`,
  ].filter(Boolean);
  const gone = `All its answers and files are taken off ${caseId ? `Case ${caseId}` : "this case"}, in Avni too`;
  const then = behind && (savedStatus(behind, FORM_STATUS_OBS[form]) === "submitted" ? "goes back to the form submitted before" : "shows another draft");
  return {
    ...draft,
    text: [
      then ? `${gone}. This cannot be undone. The case then ${then}${lastSaved(behind)}.` : `${gone}, and the form is not started then. This cannot be undone.`,
      ...(others.length ? [`It was ${others.join(", and ")}, so their answers go too.`] : []),
    ],
  };
}
