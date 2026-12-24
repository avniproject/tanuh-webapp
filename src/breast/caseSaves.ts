// What a case page does to get its forms into Avni, and what it knows meanwhile: the case as Avni holds it, the copies
// this browser keeps of what Avni does not have (drafts.ts), the automatic saves (autosave.ts) and the submit
// (submit.ts). It knows nothing of React; the page draws what it is told.
import type { EncounterApiResponse } from "@/api/types";
import { serverNow } from "@/auth/serverClock";
import { isBlank, type Answers } from "@/forms/engine/answers";
import { allElements } from "@/forms/engine/formDef";
import type { FormView } from "@/forms/engine/formState";
import { onlyRows, stillApart, withAside, type PutBack } from "./aside";
import { dropAside, links, loadAside, saveAside, setAside, updateAside, type Aside, type Asides } from "./asideStore";
import { createAutosave, type AutosaveState, type SaveOutcome, type Saver } from "./autosave";
import { CLINICIAN_FORM_KEYS, type ClinicianFormKey } from "./breastConcepts";
import { caseIdOf } from "./breastList";
import { takeUpCopies } from "./copies";
import { discardChanges, discardDraft, type DiscardResult } from "./discard";
import { changedAnswers, deleteDraft, loadDraft, markSent, sameAnswers, saveDraft, settleSent, type About, type DraftScope } from "./drafts";
import type { Sent } from "./lostReply";
import { bookReview, submitClinicianForm, wasSubmitted, type SubmitDeps, type SubmitResult } from "./submit";
import { versionOf } from "./version";
import { allInAvni, changedBetween, changedOn, openedView, registryOf, reviewUnbooked, savedView, viewOf, visitAnswers, withSaved, type WomanCase } from "./womanCase";

interface Options {
  storage: Storage;
  scope: DraftScope;
  /** The signed-in username, as Avni writes it on a save. */
  me: string;
  api: Pick<SubmitDeps, "create" | "patch" | "schedule" | "settled"> & {
    visitsOf: (subjectUuid: string, of: ClinicianFormKey) => Promise<EncounterApiResponse[]>;
    /** Something was saved: the lists are read again. */
    invalidate: () => void;
  };
  show: {
    woman: (woman: WomanCase) => void;
    state: (form: ClinicianFormKey, state: AutosaveState | null, reason?: string) => void;
    /** The form turned out to be submitted, by a submit whose answer was lost: the case has to be read afresh. */
    arrived: (form: ClinicianFormKey) => void;
    /** What somebody else's save kept out of Avni and still differs from what is saved (aside.ts). */
    asides: (asides: Asides) => void;
  };
}

export interface CaseSaves extends Saver {
  /** The case as Avni holds it, as far as this page knows; null while it is read. */
  woman: () => WomanCase | null;
  /**
   * The case was read from Avni, a reading that `began` at this time by this computer's clock. Returns what became of the
   * answers that were to go back into a form, null when none were.
   */
  opened: (read: WomanCase, began?: string) => PutBack | null;
  /**
   * The case is about to be read afresh: nothing known here applies any more. `putBack`: the answers set aside of this
   * form become changes to it again, on the version read then. On the one held here they could be out of date at once,
   * under a colleague who is still typing. Resolves when it may be read: a save on its way comes to its end first.
   */
  closed: (putBack?: ClinicianFormKey) => Promise<void>;
  /**
   * Takes in what was saved elsewhere. Returns false, and takes nothing in, when that is another version of a form that
   * has changes only here: the next save would build on it unseen and write over it, so the case is to be read afresh.
   */
  refresh: (next: (woman: WomanCase) => WomanCase) => boolean;
  /**
   * A form was changed on the screen. `unsaved`: it holds something Avni does not have. `kept`: that is in this
   * browser too, so it outlives the page. Null while the case is read afresh: the form is on its way off the screen.
   */
  changed: (form: ClinicianFormKey, view: FormView) => { unsaved: boolean; kept: boolean } | null;
  /** Submits a form. Null when the case was read afresh before its turn came: nothing was sent then. */
  submit: (form: ClinicianFormKey, view: FormView, leaving?: "remove" | "keep") => Promise<SubmitResult | null>;
  /**
   * Takes back what was entered on a form and not submitted: this browser's copy, and a draft from Avni. The case is to
   * be read afresh then. Null when it was read afresh before its turn came: nothing went then.
   */
  discard: (form: ClinicianFormKey) => Promise<DiscardResult | null>;
  /** Forgets the answers set aside of a form: what is saved stays. */
  dismiss: (form: ClinicianFormKey) => void;
  /** Books the clinician visit that a submitted assessment should have led to. Returns what to say when that failed. */
  bookReview: () => Promise<string | null>;
  /** The page changes the case itself. Until that has ended, and says whether it went in, it is on its way like a submit. */
  during: (work: () => Promise<boolean>) => Promise<void>;
}

const isSubmitted = (woman: WomanCase, form: ClinicianFormKey): boolean => wasSubmitted({ formKey: form, existing: woman.submitted[form] });

/** `sent`: what went last and got no answer. Avni may hold that, so an answer set right after it is a change to it. */
const about = (woman: WomanCase, form: ClinicianFormKey, view: FormView, sent?: Sent): About => {
  const files = Object.entries(openedView(woman, form).kept).filter(([, value]) => links(value).length);
  return {
    visit: woman.submitted[form]?.ID,
    caseId: caseIdOf(woman.screening),
    update: isSubmitted(woman, form),
    changed: [...new Set([...changedOn(woman, form, view, "kept"), ...(sent ? changedBetween(woman, form, view.kept, sent.answers) : [])])],
    ...(files.length > 0 && { had: Object.fromEntries(files) }),
  };
};

/** The places the form's hospital questions offer: their names by uuid. */
const placesOn = (woman: WomanCase, form: ClinicianFormKey): Map<string, string> =>
  new Map(
    allElements(woman.forms[form])
      .filter((e) => e.concept.dataType === "Location")
      .flatMap((e) => woman.placesOf(e).map((p) => [p.uuid, p.name])),
  );

export function createCaseSaves({ storage, scope, me, api, show }: Options): CaseSaves {
  let woman: WomanCase | null = null;
  // What was sent of a form and got no answer. While that stands, the form counts as unsaved however it reads.
  let unsure: Partial<Record<ClinicianFormKey, Sent>> = {};
  /** Those of them that were found in the browser's copies when the case was read. */
  let found = new Set<ClinicianFormKey>();
  /** The forms with something that is only here. */
  let unsaved = new Set<ClinicianFormKey>();
  let asides: Asides = {};
  /** The answers this page has in the copy of each form. One with other answers is another window's of the same user, and not this page's to delete. */
  let mine: Partial<Record<ClinicianFormKey, Answers>> = {};
  /** The case as each form of it was read, before this page's own saves of that form. */
  let asRead: Partial<Record<ClinicianFormKey, WomanCase>> = {};
  /**
   * The forms Avni holds another version of than this page works from: that version, and the answers as they were when
   * last set aside. Nothing more goes there from here. `since`: that version was written at the same moment as this page's
   * last save, so any answer given since this reading can be gone, also one that an earlier save had taken in.
   */
  let clashed: Partial<Record<ClinicianFormKey, { instead: EncounterApiResponse | null; last?: Answers; since?: WomanCase }>> = {};
  /**
   * What is to go back into a form once the case has been read. With the answers, as a full storage may not hold them, and
   * the case as the page showed it beside them.
   */
  let toPutBack: { form: ClinicianFormKey; aside: Aside; seen: WomanCase } | null = null;
  // Counts the readings of the case, by this page and one that takes it over. A save begun on an earlier one says nothing of the case as it was read since.
  let reading = 0;
  let forgotten = false;
  // What the user asked for that is on its way. The page lets them ask for one thing at a time.
  let errand: Promise<boolean> | null = null;
  const run = <T>(work: () => Promise<T>, wentIn: (result: T) => boolean): Promise<T> => {
    const doing = work();
    errand = doing.then(wentIn, () => false).finally(() => (errand = null));
    return doing;
  };

  /**
   * Sets the answers of a clashed form aside as they stand, to be shown once the case is read afresh. The copy alone
   * would not keep them: another window of the same user writes over it.
   */
  const keepApart = (of: WomanCase, form: ClinicianFormKey, view: FormView, sent?: Sent) => {
    const clash = clashed[form];
    if (!clash || forgotten) return;
    const { changed = [], ...rest } = about(of, form, view, sent);
    // Set back to what the form had, an answer is no change to it any more, but still the last one given. Where the form
    // had none, it was taken back. Only the one just given counts: a form drawn again without its answers lacks others too.
    const { last = view.kept } = clash;
    const given = changedAnswers(view.kept, last);
    const just = given.length === 1 ? { question: given[0], before: last[given[0]] } : undefined;
    const still = just && !isBlank(view.kept[just.question]) ? [just.question] : [];
    // What an earlier save put on a form that is gone, or replaced by another one, is listed with what else was on it (asideStore.ts, Aside.rest).
    const earlier = clash.since && clash.instead?.ID === rest.visit ? changedOn(clash.since, form, view, "kept") : [];
    clash.last = view.kept;
    const copy = { ...rest, answers: view.kept, savedAt: new Date().toISOString(), basedOn: versionOf(of.submitted[form]), changed: [...new Set([...changed, ...earlier, ...still])] };
    setAside(storage, scope, of.screening.ID, form, copy, clash.instead, just);
  };

  /** What the page lists of a form becomes `to`, null for nothing. */
  const list = (form: ClinicianFormKey, to: Aside | null) => {
    asides = { ...asides };
    if (to) asides[form] = to;
    else delete asides[form];
  };

  /** The same here and in the browser, where more may wait by now. */
  const relist = (of: WomanCase, form: ClinicianFormKey, to: Aside | null) => {
    const from = asides[form];
    if (!from) return;
    updateAside(storage, scope, of.screening.ID, form, from, to);
    list(form, to);
  };

  /**
   * Answers stay apart only while Avni does not hold them: typed again, say, they are in. Those set aside since the
   * reading of the case `began`, by another window of the same user, wait on in the browser whatever that reading says:
   * Avni may have held them just then, and a colleague's save undone that.
   */
  const settleAsides = (of: WomanCase, began?: string) => {
    for (const form of CLINICIAN_FORM_KEYS) {
      const aside = asides[form];
      if (!aside) continue;
      const still = stillApart(of, form, aside, me);
      if (began && aside.savedAt >= began) list(form, still);
      else relist(of, form, still);
    }
  };

  const update = (next: WomanCase, began?: string) => {
    woman = next;
    show.woman(next);
    settleAsides(next, began);
    show.asides(asides);
  };

  /**
   * What was sent of a form and may still be in Avni unheard of. One found in the browser's copy can be a save of another
   * window of the same user. Once that window has its answer the copy says so no longer, and what it saved was never on
   * this page.
   */
  const unheard = (of: WomanCase, form: ClinicianFormKey): Sent | undefined => {
    const noted = () => loadDraft(storage, scope, of.screening.ID, form)?.sent;
    if (unsure[form] && found.has(form) && JSON.stringify(noted()) !== JSON.stringify(unsure[form])) delete unsure[form];
    return unsure[form];
  };

  const dropCopy = (of: WomanCase, form: ClinicianFormKey) => {
    const copy = loadDraft(storage, scope, of.screening.ID, form);
    if (copy && mine[form] && sameAnswers(copy.answers, mine[form])) deleteDraft(storage, scope, of.screening.ID, form);
    delete mine[form];
  };

  /** This browser keeps a copy of a form for as long as it holds something Avni does not have. `sent`: these answers were just saved. */
  const keep = (of: WomanCase, form: ClinicianFormKey, view: FormView, sent: boolean) => {
    const only = !!unheard(of, form) || !allInAvni(of, form, view, sent);
    if (only) unsaved.add(form);
    else unsaved.delete(form);
    if (forgotten) return { unsaved: only, kept: false };
    if (only) {
      mine[form] = view.kept;
      return { unsaved: true, kept: saveDraft(storage, scope, of.screening.ID, form, view.kept, versionOf(of.submitted[form]), about(of, form, view, unsure[form])) };
    }
    dropCopy(of, form);
    return { unsaved: false, kept: false };
  };

  /** Makes what is listed of a form changes to it, as far as the form asks for those answers now and has no newer ones. */
  const putBackInto = (of: WomanCase, { form, seen }: { form: ClinicianFormKey; seen: WomanCase }): PutBack => {
    const update = isSubmitted(of, form);
    const aside = asides[form];
    if (!aside) return { form, update, back: 0, left: 0, newer: 0 };
    const copy = loadDraft(storage, scope, of.screening.ID, form);
    const { answers, back, left, since, newer, reading } = withAside(of, form, copy?.answers ?? openedView(of, form).kept, aside, copy?.changed, seen);
    if (back.length && !keep(of, form, viewOf(of, form, answers), false).kept) return { form, update, back: 0, left: 0, newer: 0, refused: true };
    relist(of, form, onlyRows(aside, [...left, ...since, ...reading]));
    const others = reading.length ? { anew: aside.anew } : (aside.rest || aside.mixed) && { whole: true as const };
    return { form, update, back: back.length, left: left.length, newer: newer.length, ...(since.length > 0 && { since: since.length }), ...others };
  };

  const send = async (from: WomanCase, form: ClinicianFormKey, view: FormView, mode: "draft" | "submit", leaving?: "remove" | "keep") => {
    const began = reading;
    const stands = () => reading === began && !forgotten;
    const copy = [storage, scope, from.screening.ID, form] as const;
    let basedOn = versionOf(from.submitted[form]);
    const result = await submitClinicianForm(
      {
        formKey: form,
        mode,
        form: from.forms[form],
        view,
        subject: from.subject,
        screening: from.screening,
        screenings: from.visits.screening,
        existing: from.submitted[form],
        siblings: from.visits[form],
        openClinicianVisit: isSubmitted(from, "assessment") ? !reviewUnbooked(from) : !!from.booked.clinician || !!from.submitted.clinician,
        imagingVisit: from.submitted.imaging,
        places: placesOn(from, form),
        loaded: visitAnswers(from.submitted[form], registryOf(from)),
        saved: savedView(from, form),
        leaving,
        now: serverNow(),
        me,
        unsure: unheard(from, form),
      },
      {
        ...api,
        visitsNow: (of) => api.visitsOf(from.subject.ID, of),
        onSending: (sent) => {
          if (reading !== began) return false; // it is in this browser's copy, which the page has taken up since
          if (forgotten) return;
          unsure[form] = sent;
          found.delete(form);
          mine[form] ??= sent.answers; // the note makes a copy where there is none
          markSent(...copy, basedOn, sent, about(from, form, view));
        },
        adopt: (visit) => {
          basedOn = versionOf(visit);
          if (stands()) {
            settleSent(...copy, visit);
            update(withSaved(woman!, form, visit));
          }
          const now = withSaved(from, form, visit);
          return { loaded: visitAnswers(visit, registryOf(now)), saved: savedView(now, form) };
        },
        onReopened: (review) => {
          // Taken in only as the review this page holds: a colleague's change to it is said when it is next submitted here.
          if (stands() && versionOf(woman!.submitted.clinician) === versionOf(review)) update(withSaved(woman!, "clinician", review));
          api.invalidate();
        },
        onSaved: () => {
          if (stands() && mode === "submit") dropCopy(from, form);
          api.invalidate();
        },
      },
    );
    const last = unsure[form];
    if (stands() && (result.ok || !result.unsure)) {
      delete unsure[form];
      markSent(...copy, basedOn, null);
      // A copy made only to note what was sent goes again when that was refused.
      const left = result.ok ? null : loadDraft(...copy);
      if (left && allInAvni(woman!, form, viewOf(woman!, form, left.answers))) deleteDraft(...copy);
    }
    if (stands() && result.ok && !result.arrived && asides[form]) {
      // Answered again here since, and saved: the older answer is not what they mean any more.
      relist(from, form, stillApart(from, form, asides[form], me, changedOn(from, form, view, "kept")));
      show.asides(asides);
    }
    if (stands() && !result.ok && result.stale) {
      clashed[form] = { ...clashed[form], instead: result.instead ?? null, ...(result.sameMoment && { since: asRead[form] }) };
      keepApart(woman!, form, autosave.latest(form) ?? view, last);
    }
    return { result, stands };
  };

  /**
   * One automatic save. The page is not read again after it, as she is typing in it: the visit it made or changed is
   * taken into the case held here, and what was typed meanwhile is a change to that.
   */
  const save = async (form: ClinicianFormKey, view: FormView): Promise<SaveOutcome> => {
    if (!woman) return { state: "retry" };
    // Submitted by a try whose answer was lost, and only Update may change it now.
    if (isSubmitted(woman, form)) {
      show.arrived(form);
      return { state: "saved" };
    }
    const { result, stands } = await send(woman, form, view, "draft");
    if (!result.ok) {
      if (result.retry) return { state: "retry", unsure: result.unsure };
      return { state: result.stale ? "conflict" : "refused", message: result.why ?? result.message };
    }
    if (stands() && result.arrived) show.arrived(form);
    else if (stands() && result.draft) {
      const next = withSaved(woman, form, result.draft);
      const latest = autosave.latest(form) ?? view;
      keep(next, form, latest, sameAnswers(latest.answers, view.answers));
      update(next);
    }
    return { state: "saved" };
  };

  const autosave = createAutosave<ClinicianFormKey, FormView>({
    save,
    onState: show.state,
    same: (form, a, b) => (woman ? !changedBetween(woman, form, a, b).length : sameAnswers(a, b)),
  });

  const submit: CaseSaves["submit"] = async (form, view, leaving) => {
    const began = reading;
    // A draft on its way is waited for: the submit then builds on the visit it made.
    await autosave.pause();
    if (!woman || reading !== began) return null;
    const { result } = await send(woman, form, view, "submit", leaving);
    if (!result.ok) autosave.resume();
    return result;
  };

  const discard: CaseSaves["discard"] = async (form) => {
    const began = reading;
    // A draft on its way is waited for, or its answers would come after they were taken off.
    await autosave.pause();
    if (!woman || reading !== began) return null;
    const { screening, visits, submitted, subject } = woman;
    const changesOnly = isSubmitted(woman, form);
    // A save can also have gone out from another window of the same user: the copy says so then, and Avni is asked first.
    const [own, copy] = [unheard(woman, form), loadDraft(storage, scope, screening.ID, form)];
    const tried = own ?? copy?.sent;
    // It counts as theirs alone only when it was sent on the version shown here. On a newer one a colleague's answers can be.
    const alone = own ?? (copy?.basedOn === versionOf(submitted[form]) ? tried : undefined);
    let result: DiscardResult = { ok: true };
    if (tried || (!changesOnly && submitted[form])) {
      result = await (changesOnly ? discardChanges : discardDraft)(
        { formKey: form, screening, screenings: visits.screening, saved: submitted[form], me, unsure: alone },
        { patch: api.patch, visitsNow: (of) => api.visitsOf(subject.ID, of) },
      );
      if (result.ok || result.stale) api.invalidate();
    }
    // Changes to a submitted form go also when their update, or a colleague's, turns out to be in: the form as it is saved is what was asked for.
    if (result.ok || (changesOnly && result.stale)) deleteDraft(storage, scope, screening.ID, form);
    if (!result.ok) {
      autosave.resume();
      return result;
    }
    // A colleague had discarded it too, and its answers were set aside when a save was refused: only what was listed before stays.
    if (form in clashed) {
      const listed = asides[form];
      if (listed) saveAside(storage, scope, screening.ID, form, listed);
      else dropAside(storage, scope, screening.ID, form);
    }
    return result;
  };

  const book: CaseSaves["bookReview"] = async () => {
    if (!woman) return "The case is being read again. Try again in a moment.";
    const { subject, screening, visits } = woman;
    return bookReview(
      { subject, screening, screenings: visits.screening, now: serverNow() },
      { schedule: api.schedule, visitsNow: (of) => api.visitsOf(subject.ID, of) },
    );
  };

  /** Null: the case was read afresh because an earlier try had gone in after all, and the page says so. */
  const notRefused = (result: { ok: boolean } | null) => !result || result.ok;

  return {
    woman: () => woman,
    opened: (read, began) => {
      ({ unsure, asides } = takeUpCopies(storage, scope, read));
      found = new Set(CLINICIAN_FORM_KEYS.filter((form) => unsure[form]));
      asRead = { assessment: read, imaging: read, clinician: read };
      if (toPutBack) asides = { [toPutBack.form]: toPutBack.aside, ...asides };
      settleAsides(read, began);
      const became = toPutBack && putBackInto(read, toPutBack);
      toPutBack = null;
      mine = {};
      for (const form of CLINICIAN_FORM_KEYS) mine[form] = loadDraft(storage, scope, read.screening.ID, form)?.answers;
      unsaved = new Set(CLINICIAN_FORM_KEYS.filter((form) => mine[form]));
      update(read, began);
      return became;
    },
    closed: (putBack) => {
      const aside = putBack && asides[putBack];
      toPutBack = aside && woman ? { form: putBack, aside, seen: woman } : null;
      woman = null;
      clashed = {};
      reading++;
      return autosave.reset();
    },
    refresh: (change) => {
      if (!woman) return false;
      const [before, next] = [woman, change(woman)];
      const changed = CLINICIAN_FORM_KEYS.filter((form) => versionOf(next.submitted[form]) !== versionOf(before.submitted[form]));
      if (changed.some((form) => unsaved.has(form))) return false;
      for (const form of changed) {
        // What this page last sent of it is not what Avni holds now: an answer set back to it has to go again.
        autosave.forget(form);
        asRead[form] = next;
        if (!clashed[form]) continue;
        // The page works from that version now, so it can save again, and lists what it had set aside until then.
        delete clashed[form];
        const aside = loadAside(storage, scope, next.screening.ID, form);
        if (aside) asides = { ...asides, [form]: aside };
      }
      update(next);
      return true;
    },
    changed: (form, view) => {
      if (!woman) return null;
      // A review is its writer's alone until it is submitted, and a submitted form is changed only by Update.
      const saves = form !== "clinician" && !isSubmitted(woman, form);
      const kept = keep(woman, form, view, saves && autosave.holds(form, view.answers));
      if (saves) autosave.changed(form, view, openedView(woman, form).answers);
      keepApart(woman, form, view);
      return kept;
    },
    submit: (form, view, leaving) => run(() => submit(form, view, leaving), notRefused),
    discard: (form) => run(() => discard(form), notRefused),
    dismiss: (form) => {
      if (!woman || !asides[form]) return;
      relist(woman, form, null);
      show.asides(asides);
      const latest = autosave.latest(form);
      if (latest) keepApart(woman, form, latest); // given again on a form that was refused since: that one still waits
    },
    bookReview: () => run(book, (failed) => !failed),
    during: async (work) => void (await run(work, (wentIn) => wentIn)),
    errand: () => errand,
    flush: () => (errand ? errand.then(autosave.flush) : autosave.flush()),
    idle: () => !errand && autosave.idle(),
    stop: async () => {
      await autosave.stop();
      await errand;
    },
    forget: (handedOver) => {
      forgotten = true;
      if (handedOver) reading++;
      void autosave.stop();
    },
  };
}
