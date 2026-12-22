import CheckIcon from "@mui/icons-material/Check";
import { Alert, Box, Button, ButtonBase, CircularProgress, Stack, Tooltip, Typography } from "@mui/material";
import { format } from "date-fns";
import { clearCatchmentCache } from "@/api/impl";
import { SIGN_IN_ENDED, signInEnded } from "@/auth/signInEnded";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useNavigate, useParams } from "react-router-dom";
import { invalidateEncounterSweeps, isScheduled, listEncounters, patchEncounter, scheduleEncounter, submitEncounter } from "@/api/encounters";
import { useAuth } from "@/auth/authContext";
import { BackButton } from "@/components/BackButton";
import { BREAST_HOME, breastSubjectPath } from "@/auth/programmes";
import {
  BREAST_OBS,
  BREAST_VISITS,
  CASE_COMPLETED,
  CASE_OBS,
  CLINICIAN_FORMS,
  CLINICIAN_FORM_KEYS,
  FORM_STATUS_OBS,
  REVIEW_OBS,
  SCREENING_VIEW_SKIP,
  SELF_EXAM_VIDEO_QUESTION,
  type ClinicianFormKey,
} from "@/breast/breastConcepts";
import { formVisitFor, placeName, referredForCare, riskClassOf, savedStatus, type FormStatus } from "@/breast/breastList";
import { caseNotes, formStatuses, openingStep, stepDone, stepLine, submitShown, unsentForms, type CaseStep } from "@/breast/caseSteps";
import { auditEntries, screeningChange } from "@/breast/audit";
import { AuditLog } from "@/breast/AuditLog";
import { createAutosave, registerOpenForms, type AutosaveState, type SaveOutcome } from "@/breast/autosave";
import { CompleteDialog } from "@/breast/CompleteDialog";
import { BIOPSY_WAIT_WORDS, IMAGING_OBS, caseComplete, caseProgress, groundTruth, imagingRecorded, pendingItems, pendingNames } from "@/breast/imaging";
import { deleteDraft, loadDraft, rebaseDraft, restorableDraft, sameAnswers, saveDraft, type DraftScope } from "@/breast/drafts";
import { LeavingDialog, LeavingNote } from "@/breast/LeavingDialog";
import { leavingOf, unsentResults, type Leaving } from "@/breast/leaving";
import { SelfExamVideo } from "@/breast/SelfExamVideo";
import { completeFailure, submitClinicianForm } from "@/breast/submit";
import { Card, FormStatusPill, Pill, PillButton, RiskPill } from "@/breast/ui";
import {
  OutsideArea,
  bookedVisitFor,
  changedSince,
  loadWomanCase,
  openedView,
  registryOf,
  ruleSubject,
  savedView,
  visitAnswers,
  withFresh,
  withHospital,
  withSaved,
  type WomanCase,
} from "@/breast/womanCase";
import { codedAnswerName } from "@/constants/tanuhConcepts";
import { allElements } from "@/forms/engine/formDef";
import type { FormView } from "@/forms/engine/formState";
import type { VisitDraft } from "@/forms/engine/ruleRunner";
import { FormAnswers, Line } from "@/forms/readonly/FormAnswers";
import { AvniForm } from "@/forms/screen/AvniForm";
import { CR, crText } from "@/theme/tokens";

type Step = CaseStep;

/** The note at the foot of a form not yet submitted, for each state of its autosave. */
const AUTOSAVE_NOTE: Record<Exclude<AutosaveState, "saved">, string> = {
  waiting: "Kept in this browser, not in Avni yet",
  saving: "Saving the draft to Avni…",
  failed: "Not saved to Avni yet · kept in this browser, trying again soon",
  conflict: "Not saved to Avni: someone else saved this form",
};

const savedStatusOf = (woman: WomanCase, formKey: ClinicianFormKey): FormStatus => {
  const visit = woman.submitted[formKey];
  return visit ? savedStatus(visit, FORM_STATUS_OBS[formKey]) : "not_started";
};

/** The first step: the field worker's screening, which the clinician only reads. */
const SCREENING_STEP = "Initial screening";
/** The screening answers come from the field worker's app; the clinician only reads them. */
const SCREENING_SOURCE = "Read only";
// The oral case page's words for a case outside the user's area (ReviewForm.tsx).
const NOT_AUTHORISED = "You are not authorised to view this case.";

function Crumbs({ caseId }: { caseId: string | null }) {
  return (
    <Stack component="nav" aria-label="Breadcrumb" direction="row" spacing={1} sx={{ mb: 2, fontFamily: CR.font, fontSize: 14 }}>
      <Box component={RouterLink} to={BREAST_HOME} sx={{ color: CR.heading, fontWeight: 500, textDecoration: "none", "&:hover": { textDecoration: "underline" } }}>
        Breast Cancer Screening
      </Box>
      <Box sx={{ color: CR.textMuted }}>/</Box>
      <Box sx={{ color: CR.textSecondary }}>{caseId ? `Case ${caseId}` : "Case"}</Box>
    </Stack>
  );
}

/** What the screening form worked out by rule, apart from what the field worker answered. */
function ModelPanel({ woman }: { woman: WomanCase }) {
  const obs = woman.screening.observations ?? {};
  const probability = obs[BREAST_OBS.riskProbability];
  const model = obs[BREAST_OBS.riskModel];
  const hospital = placeName(obs[BREAST_OBS.facility]) ?? (obs[BREAST_OBS.otherFacility] as string | undefined);
  // The factors are shown as the model gave them and never worked out here.
  const given = obs[BREAST_OBS.contributingFactors];
  const factors = (Array.isArray(given) ? given : [given]).filter((f): f is string => typeof f === "string" && f.trim() !== "");
  return (
    <Box>
      <Typography component="h3" sx={{ mb: 0.5, fontFamily: CR.font, fontSize: 16, fontWeight: 600, color: CR.heading }}>
        Risk and referral · from the screening
      </Typography>
      <Line label="Risk class" text={<RiskPill risk={riskClassOf(obs)} />} />
      <Line label="Risk probability" text={typeof probability === "number" ? `${(probability * 100).toFixed(1)}%` : "Not calculated"} />
      <Line label="Contributing factors" text={factors.length ? factors.join(", ") : "Not available from the model yet"} />
      {/* The stored value carries the model's settings after its name; the clinician needs only which model it was. */}
      <Line label="Risk model" text={typeof model === "string" && model.trim() ? model.split("|")[0] : "Not recorded"} />
      <Line label="Referral decision" text={referredForCare(obs) ? "Referred" : "Not referred"} />
      <Line label="Referred to" text={hospital || "Not recorded"} />
    </Box>
  );
}

/**
 * One case at one address. Keyed by the case, as the oral pages are, so moving from one case to another through the
 * browser's history starts afresh: one woman's answers never stay on the screen under another's Case ID.
 */
export function BreastWomanPage() {
  const { screeningUuid = "" } = useParams();
  return <WomanPage key={screeningUuid} screeningUuid={screeningUuid} />;
}

function WomanPage({ screeningUuid }: { screeningUuid: string }) {
  const navigate = useNavigate();
  // Always to the list, which keeps its own tab, tile and search: the browser's history may hold this same case.
  const goBack = () => {
    if (!uploading) navigate(BREAST_HOME);
  };
  const { state } = useAuth();
  const user = state.status === "ready" ? state.user : null;
  const scope: DraftScope = useMemo(
    () => ({ orgId: user?.organisationId, userUuid: user?.userUUID ?? "" }),
    [user?.organisationId, user?.userUUID],
  );
  const [woman, setWoman] = useState<WomanCase | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("responses");
  // The case the opening step was chosen for: a reload after a save keeps the step it was on.
  const openedOn = useRef<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNoticeState] = useState<{ text: string; tone: "success" | "warning" } | null>(null);
  const setNotice = (text: string | null, tone: "success" | "warning" = "success") => setNoticeState(text ? { text, tone } : null);
  const [draftSaved, setDraftSaved] = useState<Record<string, string>>({});
  // Forms whose answers now differ from what was submitted, whether or not this browser could keep them.
  const [changed, setChanged] = useState<Partial<Record<ClinicianFormKey, boolean>>>({});
  const [reload, setReload] = useState(0);
  const [autosaved, setAutosaved] = useState<Partial<Record<ClinicianFormKey, { state: AutosaveState; at: Date }>>>({});
  // The case as last read or saved, for a save that starts or ends outside a render.
  const womanRef = useRef<WomanCase | null>(null);
  womanRef.current = woman;
  // Files still uploading on the open form: until they are in, the step, the page and the case stay put.
  const [uploading, setUploading] = useState(0);
  // The load at which to ask whether to mark the case complete: the one after a submit or an update, or the
  // one on screen when the header's button is pressed. Any later load makes it stale, so it is asked once.
  const [askCompleteAt, setAskCompleteAt] = useState<number | null>(null);
  // A submit that would take something off the case, waiting for the clinician's word (leaving.ts).
  const [asking, setAsking] = useState<{ formKey: ClinicianFormKey; view: FormView; leaving: Leaving } | null>(null);
  // Looking for imaging results under a review that waits for them, and when they were last looked for.
  const [checking, setChecking] = useState(false);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  useEffect(() => {
    if (!uploading) return;
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // Chrome before 119 asks only when this is set
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [uploading]);

  useEffect(() => {
    let cancelled = false;
    setLoadError(null);
    loadWomanCase(screeningUuid)
      .then((w) => {
        if (cancelled) return;
        setWoman(w);
        // A copy begun on a version since saved over is never shown again (restorableDraft): it goes, so signing out
        // does not warn of changes she can no longer open.
        for (const k of CLINICIAN_FORM_KEYS) {
          const copy = loadDraft(window.localStorage, scope, screeningUuid, k);
          if (copy && !restorableDraft(copy, w.submitted[k]?.audit?.["Last modified at"])) deleteDraft(window.localStorage, scope, screeningUuid, k);
        }
        // A case opens where its work stands (caseSteps.ts, openingStep), once per case.
        if (openedOn.current === screeningUuid) return;
        openedOn.current = screeningUuid;
        const copyOf = (k: ClinicianFormKey) => loadDraft(window.localStorage, scope, screeningUuid, k);
        const [unsent = null] = unsentForms(w.submitted, copyOf);
        const [imaging, review] = [w.submitted.imaging, w.submitted.clinician].map((v) => v?.observations ?? {});
        setStep(openingStep(formStatuses(w.submitted, copyOf), imaging, review, unsent));
      })
      .catch(
        (e: unknown) =>
          !cancelled &&
          setLoadError(
            e instanceof OutsideArea
              ? NOT_AUTHORISED
              : signInEnded(e)
                ? SIGN_IN_ENDED
                : `This case could not be opened: ${e instanceof Error ? e.message : String(e)}`,
          ),
      );
    return () => {
      cancelled = true;
    };
  }, [screeningUuid, reload, scope]);

  const registry = useMemo(() => (woman ? registryOf(woman) : null), [woman]);
  const subject = useMemo(() => (woman && registry ? ruleSubject(woman, registry) : null), [woman, registry]);
  // One visit under edit per form, with a stable id and time for as long as the page is open.
  const drafts = useRef<Partial<Record<ClinicianFormKey, VisitDraft>>>({});

  // PE-414: a form not yet submitted goes to Avni as a draft while she works, so a colleague can carry on with it.
  const autosaveRef = useRef<(formKey: ClinicianFormKey, view: FormView) => Promise<SaveOutcome>>(async () => "failed");
  const [autosave] = useState(() =>
    createAutosave<ClinicianFormKey, FormView>({
      save: (formKey, view) => autosaveRef.current(formKey, view),
      onState: (formKey, state) => setAutosaved((a) => ({ ...a, [formKey]: { state, at: new Date() } })),
    }),
  );
  useEffect(() => {
    const flush = () => void autosave.flush();
    const whenHidden = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", whenHidden);
    window.addEventListener("online", flush);
    const close = registerOpenForms(autosave.flush);
    return () => {
      document.removeEventListener("visibilitychange", whenHidden);
      window.removeEventListener("online", flush);
      close();
      flush(); // leaving the case
    };
  }, [autosave, screeningUuid]);
  // A file is on the form once its upload ends: the draft that names it goes soon after, not at the usual pace.
  const wasUploading = useRef(false);
  useEffect(() => {
    const ended = wasUploading.current && uploading === 0;
    wasUploading.current = uploading > 0;
    if (!ended) return;
    const timer = setTimeout(() => void autosave.flush(), 1000);
    return () => clearTimeout(timer);
  }, [uploading, autosave]);

  // Every change is kept at once: a write this small is instant, and a delayed one was lost when
  // the clinician left the page or changed step within the delay.
  // Each copy records the saved version it was begun from, so it is brought back only while nobody
  // has saved the form since (drafts.ts, restorableDraft).
  // A change undone by hand leaves the form as saved: then there is no copy to keep, so nothing holds
  // Mark case complete and no "restored" note follows. A result or a file that Avni does not have is
  // kept even while its question is hidden (leaving.ts): after a wrong tap it is nowhere else.
  const keepDraft = useCallback(
    (woman: WomanCase, formKey: ClinicianFormKey, view: FormView) => {
      const same =
        (sameAnswers(view.answers, openedView(woman, formKey).answers) || autosave.holds(formKey, view.answers)) &&
        !unsentResults(woman.forms[formKey], view, savedView(woman, formKey));
      setChanged((c) => (c[formKey] === !same ? c : { ...c, [formKey]: !same }));
      if (same) {
        deleteDraft(window.localStorage, scope, screeningUuid, formKey);
        setDraftSaved((d) => (d[formKey] ? { ...d, [formKey]: "" } : d));
        return;
      }
      const basedOn = woman.submitted[formKey]?.audit?.["Last modified at"] ?? null;
      const kept = saveDraft(window.localStorage, scope, screeningUuid, formKey, view.kept, basedOn);
      setDraftSaved((d) => (!!d[formKey] === kept ? d : { ...d, [formKey]: kept ? new Date().toISOString() : "" }));
    },
    [scope, screeningUuid, autosave],
  );

  if (loadError) {
    return (
      <Box sx={crText}>
        <Crumbs caseId={null} />
        <Card sx={{ p: 4 }}>
          <Alert severity="error">{loadError}</Alert>
          <Box sx={{ mt: 2 }}>
            {/* After an ended sign-in only a reload helps: it goes to the sign-in form and keeps unsaved forms. */}
            {loadError === NOT_AUTHORISED ? null : loadError === SIGN_IN_ENDED ? (
              <PillButton onClick={() => window.location.reload()}>Reload</PillButton>
            ) : (
              <PillButton onClick={() => setReload((n) => n + 1)}>Try again</PillButton>
            )}
          </Box>
        </Card>
      </Box>
    );
  }
  if (!woman || !registry || !subject) {
    return (
      <Box sx={{ display: "grid", placeItems: "center", height: "50vh" }}>
        <CircularProgress />
      </Box>
    );
  }

  const obs = woman.screening.observations ?? {};
  const encounterId = typeof obs[BREAST_OBS.encounterId] === "string" ? (obs[BREAST_OBS.encounterId] as string) : "";
  // The screening's own number in full, as the list shows it (the oral screens' Case ID).
  // The screening's own number; none is recorded on some, and an internal id is not shown in its place.
  const caseId = encounterId || null;
  // Unsaved changes on any of the three forms (a file added to a submitted Imaging & reports form
  // included): marking the case complete would close it without them, so it waits for a save first.
  const copyOf = (k: ClinicianFormKey) => loadDraft(window.localStorage, scope, screeningUuid, k);
  const unsent = unsentForms(woman.submitted, copyOf);
  const unsavedForm = unsent[0] ?? null;
  const hospital = placeName(obs[BREAST_OBS.facility]) ?? (obs[BREAST_OBS.otherFacility] as string | undefined) ?? null;
  const screenedOn = format(new Date(woman.screening["Encounter date time"]!), "d MMM yyyy");

  const statuses = formStatuses(woman.submitted, copyOf);
  const statusOf = (formKey: ClinicianFormKey): FormStatus => statuses[formKey];
  const imagingObs = woman.submitted.imaging?.observations ?? {};
  const clinicianObs = woman.submitted.clinician?.observations ?? {};
  const imagingIn = imagingRecorded(imagingObs);
  // Who saved what, and when, is in the audit log at the foot of the page; a step says only where it stands.
  const lineOf = (formKey: ClinicianFormKey): string =>
    stepLine(formKey, statuses, imagingObs, clinicianObs, { inAvni: !!woman.submitted[formKey], unsent: unsent.includes(formKey) });
  const progress = caseProgress(
    { assessment: statusOf("assessment"), imaging: statusOf("imaging"), clinician: statusOf("clinician") },
    imagingObs,
    clinicianObs,
  );
  const stillPending = pendingItems(progress);
  const completed = caseComplete(imagingObs, clinicianObs);
  // Every step recorded and nothing pending: the case may be marked complete.
  const ready = !completed && stillPending === 0 && !!woman.submitted.clinician;
  const completeHeld = unsavedForm
    ? `${CLINICIAN_FORMS[unsavedForm].title} has changes not yet submitted. Submit or update it, then mark the case complete.`
    : uploading > 0
      ? "Files are still uploading."
      : null;
  const outcome = groundTruth(imagingObs);

  const reloadCase = () => {
    drafts.current = {};
    autosave.reset();
    setAutosaved({});
    // Copies are read afresh from storage; the next edit marks its form again, and redraws the page.
    setDraftSaved({});
    setChanged({});
    setWoman(null);
    setReload((n) => n + 1);
  };

  // PE-317: completion is the user's own statement that nothing more is expected on the case. It
  // is recorded on the clinician assessment, with who said so and when.
  const markComplete = async () => {
    const visit = woman.submitted.clinician;
    setAskCompleteAt(null);
    if (!visit || stillPending > 0 || unsavedForm) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      // The case is read again first: what this page holds may be older than a colleague's save.
      // Her area is read afresh too. If the read fails, nothing was sent, and the message says so.
      clearCatchmentCache();
      let now: WomanCase;
      try {
        now = await loadWomanCase(screeningUuid);
      } catch (err) {
        if (err instanceof OutsideArea) reloadCase();
        else setError("The case could not be read again, so it was not marked complete. Nothing was changed. Try again.");
        return;
      }
      if (changedSince(woman, now)) {
        setError("This case was changed after this page was opened, so it was not marked complete. The page now shows the saved case; check it, then mark it complete.");
        reloadCase();
        return;
      }
      await patchEncounter(visit.ID, {
        "Encounter type": BREAST_VISITS.clinician.name,
        observations: {
          [CASE_OBS.status]: CASE_COMPLETED,
          [CASE_OBS.completedBy]: user?.name || user?.username || "",
          [CASE_OBS.completedOn]: new Date().toISOString(),
        },
      });
      invalidateEncounterSweeps();
      setNotice(caseId ? `Case ${caseId} marked complete.` : "Case marked complete.");
      reloadCase();
    } catch (err) {
      const { text, reload: again } = completeFailure(err);
      setError(text);
      if (again) reloadCase();
    } finally {
      setSubmitting(false);
    }
  };

  // The rest of the case as Avni now holds it, under the review being written. A form drawn from here on starts from it.
  const refreshAround = (next: (w: WomanCase) => WomanCase) => {
    drafts.current = { clinician: drafts.current.clinician };
    setWoman((w) => (w ? next(w) : w));
  };

  // A colleague may have submitted the imaging results since the page was opened. The review is left as it is typed.
  const checkForResults = async () => {
    setChecking(true);
    setError(null);
    try {
      const now = await loadWomanCase(screeningUuid);
      refreshAround((w) => withFresh(w, now, "clinician"));
      setCheckedAt(new Date().toISOString());
    } catch (err) {
      if (err instanceof OutsideArea) reloadCase();
      else setError(signInEnded(err) ? SIGN_IN_ENDED : "The case could not be read again. Check your connection, then try again.");
    } finally {
      setChecking(false);
    }
  };

  /** This case's saved visit of one form, read again: any later referral of hers is another case (breastList.ts, formVisitFor). */
  const savedVisit = async (woman: WomanCase, formKey: ClinicianFormKey) => {
    const now = await listEncounters({ encounterType: BREAST_VISITS[formKey].name, subjectId: woman.subject.ID, size: 100 });
    return formVisitFor(woman.screening, now.content.filter((e) => e["Encounter type"] === BREAST_VISITS[formKey].name), woman.nextReferralAt);
  };

  /** Sends one form of `woman` to Avni, as a draft or as submitted. */
  const send = (woman: WomanCase, formKey: ClinicianFormKey, view: FormView, mode: "draft" | "submit", onSaved: () => void, leaving?: "remove" | "keep") =>
    submitClinicianForm(
      {
        formKey,
        mode,
        form: woman.forms[formKey],
        view,
        subject: woman.subject,
        screening: woman.screening,
        existing: woman.submitted[formKey] ?? woman.booked[formKey],
        siblings: woman.visits[formKey],
        openClinicianVisit: !!woman.booked.clinician || !!woman.submitted.clinician,
        imagingVisit: woman.submitted.imaging,
        reviewVisit: woman.submitted.clinician,
        placeUuids: new Set(
          allElements(woman.forms[formKey])
            .filter((e) => e.concept.dataType === "Location")
            .flatMap((e) => woman.placesOf(e).map((p) => p.uuid)),
        ),
        loaded: visitAnswers(woman.submitted[formKey], registryOf(woman)),
        saved: savedView(woman, formKey),
        leaving,
        now: new Date(),
      },
      {
        create: (body) => submitEncounter(null, body),
        findSubmitted: () => savedVisit(woman, formKey),
        findBooked: async () => {
          const now = await listEncounters({ encounterType: BREAST_VISITS[formKey].name, subjectId: woman.subject.ID, size: 100 });
          return bookedVisitFor(now.content.filter((e) => e["Encounter type"] === BREAST_VISITS[formKey].name), woman.nextReferralAt);
        },
        imagingNow: () => savedVisit(woman, "imaging"),
        clinicianVisitExists: async () => {
          const now = await listEncounters({ encounterType: BREAST_VISITS.clinician.name, subjectId: woman.subject.ID, size: 100 });
          const mine = now.content.filter((e) => !e.Voided && e["Encounter type"] === BREAST_VISITS.clinician.name);
          return mine.some(isScheduled) || !!formVisitFor(woman.screening, mine, woman.nextReferralAt);
        },
        patch: patchEncounter,
        schedule: scheduleEncounter,
        onReopened: (review) => {
          // The app's own change to the review: what is typed there and not sent yet still belongs to it.
          const [from, to] = [woman.submitted.clinician, review].map((v) => v?.audit?.["Last modified at"]);
          if (from && to) rebaseDraft(window.localStorage, scope, screeningUuid, "clinician", from, to);
          setWoman((w) => (w ? withSaved(w, "clinician", review) : w));
          invalidateEncounterSweeps();
        },
        onSaved,
      },
    );

  // The page is not read again after a draft goes: the clinician is typing in it. The saved visit is taken into the
  // case held here instead, so the next save, a draft or the submit, builds on it.
  autosaveRef.current = async (formKey, view) => {
    const before = womanRef.current;
    if (!before || savedStatusOf(before, formKey) === "submitted") return "failed";
    const caseUuid = before.screening.ID;
    const result = await send(before, formKey, view, "draft", invalidateEncounterSweeps);
    if (!result.ok) return result.stale ? "conflict" : "failed";
    const visit = await savedVisit(before, formKey).catch(() => null);
    if (!visit) return "failed"; // saved, but its version is not known: the next try finds it
    const latest = autosave.latest(formKey) ?? view;
    const inAvni = savedView(withSaved(before, formKey, visit), formKey);
    if (sameAnswers(latest.answers, view.answers) && !unsentResults(before.forms[formKey], latest, inAvni)) deleteDraft(window.localStorage, scope, caseUuid, formKey);
    else saveDraft(window.localStorage, scope, caseUuid, formKey, latest.kept, visit.audit?.["Last modified at"] ?? null);
    const now = womanRef.current;
    if (now?.screening.ID === caseUuid) {
      const next = withSaved(now, formKey, visit);
      womanRef.current = next; // a save waiting for this one starts before the next render
      const open = drafts.current[formKey];
      if (open) drafts.current[formKey] = { ...open, uuid: visit.ID };
      setDraftSaved((d) => ({ ...d, [formKey]: "" }));
      setWoman(next);
    }
    return "saved";
  };

  const submit = async (formKey: ClinicianFormKey, view: FormView, leaving?: "remove" | "keep") => {
    setAsking(null);
    setSubmitting(true);
    setError(null);
    setNotice(null);
    // A draft on its way is waited for; the submit then builds on the visit it saved.
    await autosave.pause();
    const onSaved = () => {
      deleteDraft(window.localStorage, scope, screeningUuid, formKey);
      setDraftSaved((d) => ({ ...d, [formKey]: "" }));
      invalidateEncounterSweeps();
    };
    const result = await send(womanRef.current ?? woman, formKey, view, "submit", onSaved, leaving);
    setSubmitting(false);
    if (!result.ok) {
      autosave.resume();
      if (result.leaving) {
        setAsking({ formKey, view, leaving: result.leaving });
        return;
      }
      setError(result.message);
      const { imagingNow } = result;
      // With the imaging form gone altogether the case is read afresh; a review typed so far comes back from this browser.
      if (result.stale || imagingNow === null) reloadCase();
      else if (imagingNow) {
        refreshAround((w) => withSaved(w, "imaging", imagingNow));
        invalidateEncounterSweeps();
      }
      return;
    }
    if (result.warning) setNotice(result.warning, "warning");
    else setNotice(`${CLINICIAN_FORMS[formKey].title} saved.`);
    // What is on screen is now older than Avni. Drop it and load afresh, so the form redraws from
    // the saved visit and a second save cannot be built from, or sent to, what was there before.
    // If that load finds nothing left pending, it offers to mark the case complete.
    setAskCompleteAt(reload + 1);
    reloadCase();
    // A first submit moves on to the step that follows; an update stays where it is.
    const first = statusOf(formKey) !== "submitted";
    if (first && formKey === "assessment") setStep("imaging");
    if (first && formKey === "imaging" && statusOf("clinician") !== "submitted") setStep("clinician");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const formStep = (formKey: ClinicianFormKey) => {
    const submitted = woman.submitted[formKey];
    const savedVersion = submitted?.audit?.["Last modified at"] ?? null;
    const kept = restorableDraft(loadDraft(window.localStorage, scope, screeningUuid, formKey), savedVersion);
    const visit = (drafts.current[formKey] ??= {
      uuid: submitted?.ID ?? woman.booked[formKey]?.ID ?? `new-${formKey}`,
      encounterType: BREAST_VISITS[formKey].name,
      encounterDateTime: submitted?.["Encounter date time"] ? new Date(submitted["Encounter date time"]) : new Date(),
    });
    const saved = draftSaved[formKey];
    const status = statusOf(formKey);
    const auto = autosaved[formKey];
    // What Avni holds of a form not yet submitted, and what only this browser does.
    const draftNote = (): string | null => {
      if (auto?.state === "saved") return `Draft saved to Avni at ${format(auto.at, "HH:mm")}`;
      if (auto) return AUTOSAVE_NOTE[auto.state];
      if (kept) return `Kept in this browser, not in Avni yet · last change ${format(new Date(kept.savedAt), "d MMM yyyy, HH:mm")}`;
      return savedVersion ? `Draft in Avni · last saved ${format(new Date(savedVersion), "d MMM yyyy, HH:mm")}` : null;
    };
    const opened = openedView(woman, formKey);
    // Saved answers that are not on the screen: hidden results a colleague's draft still holds, and answers the screening has closed since.
    const offScreen = submitted ? leavingOf(woman.forms[formKey], opened, opened, () => false) : null;
    return (
      <AvniForm
        // A reload after a save, or another form, starts the screen from what Avni now holds.
        // Not its visit's id: the first autosave creates the visit, and the form must stay as it is under her hands.
        key={`${formKey}-${woman.screening.ID}-${reload}`}
        form={woman.forms[formKey]}
        subject={subject}
        draft={visit}
        // A draft kept from before her institution was filled in for her gets it now.
        initialAnswers={kept ? withHospital(woman, formKey, kept.answers) : opened.kept}
        // Answers a form in progress was left with, never sent: opening it sends them, with no further change needed.
        startsChanged={!!kept && status !== "submitted"}
        placesOf={woman.placesOf}
        placesFailed={woman.placesFailed}
        submitLabel={status === "submitted" ? "Update" : CLINICIAN_FORMS[formKey].submit}
        savedNote={
          status === "submitted"
            ? `Submitted${
                // "restored" only for a copy found on opening; one written as she types is kept, not restored.
                kept
                  ? saved
                    ? " · unsaved changes kept in this browser until you sign out"
                    : ` · unsaved changes from ${format(new Date(kept.savedAt), "d MMM yyyy, HH:mm")} restored`
                  : ""
              }`
            : draftNote()
        }
        // No draft button: every change is kept in this browser as it is made (keepDraft) and sent to Avni soon after.
        // A submitted form offers Update once an answer differs from it, here or in a copy brought back.
        submitHidden={!submitShown(status, kept !== null || !!changed[formKey])}
        submitBlocked={
          formKey === "clinician" && !imagingIn && status !== "submitted"
            ? `This can be submitted once imaging results are recorded in Imaging & reports, or imaging is marked not performed. Your answers are saved as a draft until then.${
                checkedAt ? ` No results yet at ${format(new Date(checkedAt), "HH:mm")}.` : ""
              }`
            : null
        }
        blockedAction={{ label: checking ? "Checking…" : "Check for results", onClick: () => void checkForResults(), disabled: checking }}
        below={(element, value) =>
          // Once she says yes to the video, it is offered right under that question.
          element.concept.name === SELF_EXAM_VIDEO_QUESTION &&
          element.concept.answers.find((a) => a.uuid === value)?.name === "Yes" ? (
            <SelfExamVideo />
          ) : null
        }
        header={
          formKey === "clinician" ? (
            <Card sx={{ p: { xs: 2, sm: 3 } }}>
              <Typography component="h3" sx={{ fontFamily: CR.font, fontSize: 16, fontWeight: 600, color: CR.heading }}>
                Ground truth outcome
              </Typography>
              <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mt: 1, flexWrap: "wrap", rowGap: 0.5 }}>
                <Pill tone={outcome === "High" ? "high" : outcome === "Low" ? "low" : "idle"}>
                  {outcome ?? "Not yet calculated"}
                </Pill>
                <Typography sx={{ fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>
                  From Imaging &amp; reports: High when any BI-RADS is 3, 4 or 5, or breast density is C or D. Low otherwise, including when imaging was not performed. Not
                  editable.
                </Typography>
              </Stack>
            </Card>
          ) : (
            offScreen && <LeavingNote leaving={offScreen} screeningChange={screeningChange(woman.screening)} />
          )
        }
        readOnly={false}
        submitting={submitting}
        error={
          error ??
          (auto?.state === "conflict"
            ? "Someone else saved this form while you were working on it. Your answers on this page are no longer being saved. Note what you need, then reload the page to carry on from the saved form."
            : null)
        }
        onChange={(view) => {
          keepDraft(woman, formKey, view);
          // A submitted form is changed only by Update, never by a half-made edit.
          if (status !== "submitted") autosave.changed(formKey, view, opened.answers);
        }}
        onUploadingChange={setUploading}
        onSubmit={(view) => void submit(formKey, view)}
      />
    );
  };

  const goTo = (next: Step) => {
    if (uploading && next !== step) return;
    void autosave.flush();
    setStep(next);
    setError(null);
    window.scrollTo({ top: 0 });
  };

  const steps: Array<{ key: Step; title: string; line: string }> = [
    // Filled by the field worker on the phone; nothing here can change it.
    { key: "responses", title: SCREENING_STEP, line: SCREENING_SOURCE },
    { key: "assessment", title: CLINICIAN_FORMS.assessment.title, line: lineOf("assessment") },
    { key: "imaging", title: CLINICIAN_FORMS.imaging.title, line: lineOf("imaging") },
    { key: "clinician", title: CLINICIAN_FORMS.clinician.title, line: lineOf("clinician") },
  ];

  return (
    <Box sx={crText}>
      <Crumbs caseId={caseId} />

      <Card sx={{ p: { xs: 2, sm: 3 }, mb: 2 }}>
        <Stack direction="row" alignItems="flex-start" justifyContent="space-between" sx={{ flexWrap: "wrap", gap: 1.5 }}>
          {/* Shrinks so its pills wrap before the button leaves the row; the button wraps only on a phone. */}
          <Box sx={{ flex: "1 1 320px", minWidth: 0 }}>
            {/* A gap, not spacing: spacing's margins indent a pill that wraps to the next line. */}
            <Stack direction="row" alignItems="center" sx={{ flexWrap: "wrap", columnGap: 1.5, rowGap: 1 }}>
              <BackButton onBack={goBack} />
              <Typography variant="h5" component="h1" sx={{ fontWeight: 700 }}>
                {caseId ? `Case ${caseId}` : "Case ID not recorded"}
              </Typography>
              <RiskPill risk={riskClassOf(obs)} />
              {hospital && <Pill tone="idle">Referred to {hospital}</Pill>}
              <Pill tone={completed ? "submitted" : "draft"}>
                {completed ? "Case complete" : stillPending ? `Open · ${stillPending} pending` : "Open · nothing pending"}
              </Pill>
            </Stack>
            <Typography sx={{ mt: 0.75, fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
              {typeof obs[BREAST_OBS.age] === "number" ? `${obs[BREAST_OBS.age] as number} years · ` : ""}
              Screened {screenedOn}
            </Typography>
            {!completed && stillPending > 0 && (
              <Typography sx={{ mt: 0.5, fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>Pending: {pendingNames(progress)}</Typography>
            )}
          </Box>
          {ready && (
            <Tooltip title={completeHeld ?? ""}>
              {/* A disabled button gets no pointer events, so the tooltip hangs on this wrapper. */}
              <span>
                <PillButton variant="filled" disabled={submitting || !!completeHeld} onClick={() => setAskCompleteAt(reload)}>
                  Mark case complete
                </PillButton>
              </span>
            </Tooltip>
          )}
        </Stack>
        {woman.newerScreening && (
          <Alert severity="warning" sx={{ mt: 1.5 }}>
            She has been screened again since this screening.
          </Alert>
        )}
        {woman.earlierBiopsy && (
          <Alert
            severity="warning"
            sx={{ mt: 1.5 }}
            action={
              <Button
                component={RouterLink}
                to={breastSubjectPath(woman.earlierBiopsy.screeningUuid)}
                color="inherit"
                size="small"
                disabled={uploading > 0}
                sx={{ whiteSpace: "nowrap" }}
              >
                Open that case
              </Button>
            }
          >
            An earlier case of hers{woman.earlierBiopsy.caseId ? `, ${woman.earlierBiopsy.caseId},` : ""} is still waiting for a biopsy ({BIOPSY_WAIT_WORDS[woman.earlierBiopsy.wait]}).
          </Alert>
        )}
        {caseNotes(imagingObs, clinicianObs).map((note) => (
          <Alert key={note} severity="warning" sx={{ mt: 1.5 }}>
            {note}
          </Alert>
        ))}
      </Card>

      {notice && (
        <Alert severity={notice.tone} sx={{ mb: 2 }}>
          {notice.text}
        </Alert>
      )}
      {/* On a form step, the form shows its own errors; Mark case complete's show here. */}
      {error && step === "responses" && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <Stack direction={{ xs: "column", md: "row" }} spacing={1.5} role="tablist" aria-label="Steps" sx={{ mb: 2.5 }}>
        {steps.map((s, i) => {
          const on = step === s.key;
          // Green once done; the blue border still marks the step that is open.
          const done = stepDone(s.key, statuses, imagingObs, clinicianObs);
          return (
            <ButtonBase
              key={s.key}
              role="tab"
              aria-selected={on}
              disabled={!on && uploading > 0}
              onClick={() => goTo(s.key)}
              sx={{
                flex: 1,
                justifyContent: "flex-start",
                gap: 1.5,
                p: 2,
                textAlign: "left",
                borderRadius: CR.radius.card,
                bgcolor: done ? CR.doneSubtle : on ? CR.selected : CR.surface,
                border: `1.5px solid ${on ? CR.brand : done ? CR.doneBorder : CR.border}`,
                "&:hover": { bgcolor: done ? CR.doneHover : on ? CR.selected : CR.navHover },
                "&:focus-visible": { outline: `2px solid ${CR.brand}`, outlineOffset: 2 },
              }}
            >
              <Box
                aria-hidden
                sx={{
                  width: 30,
                  height: 30,
                  borderRadius: "50%",
                  flexShrink: 0,
                  display: "grid",
                  placeItems: "center",
                  bgcolor: done ? CR.done : on ? CR.brand : CR.divider,
                  color: done || on ? "#fff" : CR.textSecondary,
                  fontFamily: CR.font,
                  fontSize: 13,
                  fontWeight: 600,
                }}
              >
                {done ? <CheckIcon sx={{ fontSize: 18 }} /> : i + 1}
              </Box>
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontFamily: CR.font, fontSize: 15, fontWeight: 600, color: on ? CR.brandPressed : CR.text }}>{s.title}</Typography>
                <Typography sx={{ fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>{s.line}</Typography>
              </Box>
            </ButtonBase>
          );
        })}
      </Stack>

      {step === "responses" && (
        <Card sx={{ p: { xs: 2, sm: 3 } }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 2, flexWrap: "wrap", rowGap: 1 }}>
            <Typography variant="h6" component="h2">
              {woman.forms.screening.name}
            </Typography>
            <Pill tone="idle">{SCREENING_SOURCE}</Pill>
          </Stack>
          <Stack spacing={2.5}>
            <FormAnswers form={woman.forms.screening} answers={visitAnswers(woman.screening, registry).answers} skip={SCREENING_VIEW_SKIP} />
            <ModelPanel woman={woman} />
          </Stack>
          <Stack direction="row" justifyContent="flex-end" sx={{ mt: 3 }}>
            <PillButton variant="filled" onClick={() => goTo("assessment")}>
              Continue to detailed assessment
            </PillButton>
          </Stack>
        </Card>
      )}
      {step !== "responses" && (
        <Box>
          <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mb: 2, flexWrap: "wrap", rowGap: 1 }}>
            <Typography variant="h6" component="h2">
              {CLINICIAN_FORMS[step].title}
            </Typography>
            <FormStatusPill status={statusOf(step)} />
          </Stack>
          {formStep(step)}
        </Box>
      )}

      <AuditLog entries={auditEntries(woman, SCREENING_STEP)} />

      <LeavingDialog
        leaving={asking?.leaving ?? null}
        update={!!asking && statusOf(asking.formKey) === "submitted"}
        screeningChange={screeningChange(woman.screening)}
        onAnswer={(answer) => asking && void submit(asking.formKey, asking.view, answer)}
        onClose={() => setAsking(null)}
      />
      <CompleteDialog
        open={askCompleteAt === reload && ready && !unsavedForm && !submitting && uploading === 0}
        caseId={caseId}
        finalDiagnosis={codedAnswerName(clinicianObs[REVIEW_OBS.finalDiagnosis]) ?? null}
        biopsyResult={codedAnswerName(imagingObs[IMAGING_OBS.biopsyResult]) ?? null}
        onClose={() => setAskCompleteAt(null)}
        onComplete={() => void markComplete()}
      />
    </Box>
  );
}
