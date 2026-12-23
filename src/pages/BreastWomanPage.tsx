import CheckIcon from "@mui/icons-material/Check";
import { Alert, Box, Button, ButtonBase, CircularProgress, Stack, Tooltip, Typography } from "@mui/material";
import { format } from "date-fns";
import { clearCatchmentCache } from "@/api/impl";
import { SIGN_IN_ENDED, signInEnded } from "@/auth/signInEnded";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useBlocker, useNavigate, useParams } from "react-router-dom";
import { patchEncounter, scheduleEncounter, submitEncounter } from "@/api/encounters";
import { useAuth } from "@/auth/authContext";
import { serverNow } from "@/auth/serverClock";
import { BackButton } from "@/components/BackButton";
import { UploadingDialog } from "@/components/UploadingDialog";
import { BREAST_HOME, breastSubjectPath } from "@/auth/programmes";
import {
  BREAST_OBS,
  BREAST_VISITS,
  CASE_COMPLETED,
  CASE_OBS,
  CLINICIAN_FORMS,
  CLINICIAN_FORM_KEYS,
  REVIEW_OBS,
  SCREENING_VIEW_SKIP,
  SELF_EXAM_VIDEO_QUESTION,
  type ClinicianFormKey,
} from "@/breast/breastConcepts";
import { caseIdOf, placeName, referredForCare, riskClassOf, type FormStatus } from "@/breast/breastList";
import {
  caseLine,
  caseNotes,
  checkedNote,
  closingNote,
  earlierNote,
  formStatuses,
  formWarning,
  openingStep,
  outcomeNote,
  overSubmittedNote,
  reviewHeld,
  savedNote,
  savedText,
  stepDone,
  stepLine,
  submitShown,
  unsentForms,
  type CaseStep,
} from "@/breast/caseSteps";
import { AsideAlert } from "@/breast/AsideAlert";
import { asideNote, asideRows, putBackNote } from "@/breast/aside";
import type { Asides } from "@/breast/asideStore";
import { auditEntries, screeningChange } from "@/breast/audit";
import { AuditLog } from "@/breast/AuditLog";
import { openCase, type AutosaveState } from "@/breast/autosave";
import { createCaseSaves } from "@/breast/caseSaves";
import { CompleteDialog } from "@/breast/CompleteDialog";
import { IMAGING_OBS, caseComplete, caseProgress, diagnosisToCheck, groundTruth, pendingItems, pendingNames } from "@/breast/imaging";
import { discardQuestion } from "@/breast/discard";
import { DiscardDialog } from "@/breast/DiscardDialog";
import { loadDraft, restorableDraft, type DraftScope } from "@/breast/drafts";
import { LeavingDialog, LeavingNote } from "@/breast/LeavingDialog";
import { leavingOf, type Leaving } from "@/breast/leaving";
import { casesChanged } from "@/breast/loadBreastCases";
import { SelfExamVideo } from "@/breast/SelfExamVideo";
import { completeFailure, settled } from "@/breast/submit";
import { Card, FormStatusPill, Pill, PillButton, RiskPill } from "@/breast/ui";
import {
  OutsideArea,
  changedSince,
  formBehind,
  loadWomanCase,
  openedView,
  registryOf,
  reviewUnbooked,
  ruleSubject,
  rulesDate,
  visitAnswers,
  visitsOf,
  withFresh,
  withHospital,
  withSaved,
  type WomanCase,
} from "@/breast/womanCase";
import { codedAnswerName } from "@/constants/tanuhConcepts";
import type { FormView } from "@/forms/engine/formState";
import type { VisitDraft } from "@/forms/engine/ruleRunner";
import { FormAnswers, Line } from "@/forms/readonly/FormAnswers";
import { AvniForm } from "@/forms/screen/AvniForm";
import { CR, crText } from "@/theme/tokens";

type Step = CaseStep;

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
  const goBack = () => navigate(BREAST_HOME);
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
  // What the page is doing with the case, one thing at a time.
  const [busy, setBusy] = useState<"saving" | "checking" | "discarding" | "booking" | null>(null);
  // `form`: the one whose submit or discard it is about. `stale`: that was refused, as Avni held something else by then.
  const [error, setErrorState] = useState<{ text: string; form?: ClinicianFormKey; stale?: true } | null>(null);
  const setError = (text: string | null, about: { form?: ClinicianFormKey; stale?: true } = {}) => setErrorState(text ? { text, ...about } : null);
  /** Such a refusal is old news once the form is saved again, or what it kept out is off the list; `any` failure is once the form is held back anew. */
  const clearError = (form: ClinicianFormKey, any = false) => setErrorState((e) => (e?.form === form && (any || e.stale) ? null : e));
  // `list`: the form whose answers listed above it speaks of. It goes with that list.
  const [notice, setNoticeState] = useState<{ text: string; tone: "success" | "warning"; list?: ClinicianFormKey } | null>(null);
  const setNotice = (text: string | null, tone: "success" | "warning" = "success") => setNoticeState(text ? { text, tone } : null);
  // The forms changed on this page: whether they hold something Avni does not have, and whether this browser keeps that.
  const [changed, setChanged] = useState<Partial<Record<ClinicianFormKey, { unsaved: boolean; kept: boolean }>>>({});
  const [reload, setReload] = useState(0);
  const [autosaved, setAutosaved] = useState<Partial<Record<ClinicianFormKey, { state: AutosaveState; at: Date; reason?: string }>>>({});
  // Answers of the user's that somebody else's save kept out of Avni (aside.ts).
  const [asides, setAsides] = useState<Asides>({});
  // Files still uploading on the open form: until they are in, the step and the case stay put, and leaving is asked about.
  const [uploading, setUploading] = useState(0);
  // A submit that would take something off the case, waiting for the clinician's word (leaving.ts).
  const [asking, setAsking] = useState<{ formKey: ClinicianFormKey; view: FormView; leaving: Leaving } | null>(null);
  // The form whose changes or draft are to go, waiting for the user's word (discard.ts).
  const [toDiscard, setToDiscard] = useState<ClinicianFormKey | null>(null);
  // Whether to ask to mark the case complete, and at which load: the one after a submit or an update, or the one
  // on screen when the header's button is `pressed`. Any later load makes it stale, so it is asked once.
  const [askComplete, setAskComplete] = useState<{ load: number; pressed: boolean } | null>(null);
  // What the last look for imaging results found, under a review that waits for them.
  const [checked, setChecked] = useState<string | null>(null);
  useEffect(() => {
    if (!uploading) return;
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // Chrome before 119 asks only when this is set
    };
    window.addEventListener("beforeunload", hold);
    return () => window.removeEventListener("beforeunload", hold);
  }, [uploading]);
  // The same for every way out of the page inside the app: the header, the page trail, a link, the browser's Back button.
  const leaving = useBlocker(({ currentLocation, nextLocation }) => uploading > 0 && nextLocation.pathname !== currentLocation.pathname);
  useEffect(() => {
    if (!uploading && leaving.state === "blocked") leaving.reset(); // it has ended: the form shows the file, or why it failed
  }, [uploading, leaving]);

  // PE-414: everything this page saves goes through here (caseSaves.ts). A form not yet submitted goes to Avni as a
  // draft while she works, so a colleague can carry on with it; a clinician review only when it is submitted.
  const arrived = useRef<(formKey: ClinicianFormKey) => void>(() => {});
  const [saves] = useState(() =>
    createCaseSaves({
      storage: window.localStorage,
      scope,
      me: user?.username ?? "",
      api: {
        create: (body) => submitEncounter(null, body),
        patch: patchEncounter,
        schedule: scheduleEncounter,
        settled,
        visitsOf,
        invalidate: casesChanged,
      },
      show: {
        woman: setWoman,
        state: (formKey, state, reason) => {
          setAutosaved((a) => ({ ...a, [formKey]: state ? { state, at: new Date(), reason } : undefined }));
          if (state === "conflict") setNotice(null); // "Your answers are back" would stand beside those that are not
          if (state === "conflict" || state === "saved") clearError(formKey, state === "conflict");
        },
        arrived: (formKey) => arrived.current(formKey),
        asides: (listed) => {
          setAsides(listed);
          setNoticeState((n) => (n?.list && !listed[n.list] ? null : n));
        },
      },
    }),
  );
  // Before the case is read: what this page, or an earlier one of this case, still has on its way is waited for (autosave.ts).
  const handedOver = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const opened = openCase(`${scope.orgId}|${scope.userUuid}|${screeningUuid}`, saves);
    handedOver.current = opened.ready;
    const flush = () => void saves.flush();
    const whenHidden = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", whenHidden);
    window.addEventListener("online", flush);
    return () => {
      document.removeEventListener("visibilitychange", whenHidden);
      window.removeEventListener("online", flush);
      opened.leave();
    };
  }, [saves, scope, screeningUuid]);

  useEffect(() => {
    let cancelled = false;
    let began = "";
    setLoadError(null);
    handedOver.current
      .then(() => {
        began = new Date().toISOString();
        return loadWomanCase(screeningUuid);
      })
      .then((w) => {
        if (cancelled) return;
        const became = saves.opened(w, began);
        if (became) setNoticeState({ ...putBackNote(became), list: became.left || became.since || became.refused || became.anew !== undefined ? became.form : undefined });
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
  }, [screeningUuid, reload, scope, saves]);

  // The browser's tab names the case too, for somebody with several open: by its Case ID, never by her name.
  const tabCase = woman && caseIdOf(woman.screening);
  useEffect(() => {
    if (!tabCase) return;
    const plain = document.title;
    document.title = `Case ${tabCase} · ${plain}`;
    return () => {
      document.title = plain;
    };
  }, [tabCase]);

  const registry = useMemo(() => (woman ? registryOf(woman) : null), [woman]);
  const subject = useMemo(() => (woman && registry ? ruleSubject(woman, registry) : null), [woman, registry]);
  // One visit under edit per form, with a stable id and time for as long as the page is open.
  const drafts = useRef<Partial<Record<ClinicianFormKey, VisitDraft>>>({});

  // A file is on the form once its upload ends: the draft that names it goes soon after, not at the usual pace.
  const wasUploading = useRef(false);
  useEffect(() => {
    const ended = wasUploading.current && uploading === 0;
    wasUploading.current = uploading > 0;
    if (!ended) return;
    const timer = setTimeout(() => void saves.flush(), 1000);
    return () => clearTimeout(timer);
  }, [uploading, saves]);

  // Every change is kept in this browser at once: a write this small is instant, and a delayed one was lost when the
  // clinician left the page or changed step within the delay.
  const noteChange = (formKey: ClinicianFormKey, view: FormView) => {
    const now = saves.changed(formKey, view);
    if (!now) return;
    setChanged((c) => (c[formKey]?.unsaved === now.unsaved && c[formKey]?.kept === now.kept ? c : { ...c, [formKey]: now }));
  };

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
  // The screening's own number in full, as the list shows it. None is recorded on some, and an internal id is not shown in its place.
  const caseId = caseIdOf(woman.screening);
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
  // Who saved what, and when, is in the audit log at the foot of the page; a step says only where it stands.
  const lineOf = (formKey: ClinicianFormKey): string =>
    stepLine(formKey, statuses, imagingObs, clinicianObs, {
      inAvni: !!woman.submitted[formKey],
      unsent: unsent.includes(formKey),
      auto: autosaved[formKey]?.state,
    });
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
  const outcomeCanChange = outcomeNote(outcome, statusOf("imaging"));
  // The step, and the case, stay put while files upload and while a save or a check is under way: a form drawn meanwhile
  // would start from answers that the save or the check is about to replace, and an update would put them back.
  const held = uploading > 0 || busy !== null;

  /** `putBack`: the answers of the user's listed above this form go back into it, on the version read now. */
  const reloadCase = (putBack?: ClinicianFormKey) => {
    drafts.current = {};
    handedOver.current = saves.closed(putBack);
    setAutosaved({});
    // Copies are read afresh from storage; the next edit marks its form again, and redraws the page.
    setChanged({});
    setWoman(null);
    setReload((n) => n + 1);
  };
  arrived.current = (formKey) => {
    setError(null);
    setNotice(savedText(caseId, formKey));
    // A file on its way needs the form it was added to: it goes on as a change to the submitted form.
    if (!uploading) reloadCase();
  };

  const discard = async (formKey: ClinicianFormKey) => {
    const { title } = CLINICIAN_FORMS[formKey];
    const changesOnly = statusOf(formKey) === "submitted";
    setBusy("discarding");
    setError(null);
    setNotice(null);
    const result = await saves.discard(formKey);
    setBusy(null);
    setToDiscard(null);
    if (!result) return;
    if (!result.ok) setError(result.message, { form: formKey, stale: result.stale });
    else if (changesOnly) setNotice(`Your changes to ${title} were discarded.`);
    else setNotice(["The draft of", title, "was discarded.", result.warning].filter(Boolean).join(" "), result.warning ? "warning" : "success");
    if (result.ok || result.stale) reloadCase();
  };

  const putBack = (formKey: ClinicianFormKey) => {
    setError(null);
    setNotice(null);
    reloadCase(formKey);
    setStep(formKey);
  };

  const bookVisit = async () => {
    setBusy("booking");
    setNotice(null);
    const failed = await saves.bookReview();
    setBusy(null);
    if (failed) setNotice(failed, "warning");
    else {
      setNotice("The clinician visit is booked.");
      reloadCase();
    }
  };

  // PE-317: completion is the user's own statement that nothing more is expected on the case. It
  // is recorded on the clinician assessment, with who said so and when. Returns whether it was.
  const markComplete = async (): Promise<boolean> => {
    const visit = woman.submitted.clinician;
    setAskComplete(null);
    if (!visit || stillPending > 0 || unsavedForm) return false;
    setBusy("saving");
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
        else if (signInEnded(err)) setError(completeFailure(err).text);
        else setError("The case could not be read again, so it was not marked complete. Nothing was changed. Try again.");
        return false;
      }
      if (changedSince(woman, now)) {
        setError("This case was changed after this page was opened, so it was not marked complete. The page now shows the saved case; check it, then mark it complete.");
        reloadCase();
        return false;
      }
      await patchEncounter(visit.ID, {
        "Encounter type": BREAST_VISITS.clinician.name,
        observations: {
          [CASE_OBS.status]: CASE_COMPLETED,
          [CASE_OBS.completedBy]: user?.name || user?.username || "",
          [CASE_OBS.completedOn]: serverNow().toISOString(),
        },
      });
      casesChanged();
      setNotice(caseId ? `Case ${caseId} marked complete.` : "Case marked complete.");
      reloadCase();
      return true;
    } catch (err) {
      const { text, reload: again } = completeFailure(err);
      setError(text);
      if (again) reloadCase();
      return false;
    } finally {
      setBusy(null);
    }
  };

  // The rest of the case as Avni now holds it, under the review being written. A form drawn from here on starts from it.
  const refreshAround = (next: (w: WomanCase) => WomanCase) => {
    if (saves.refresh(next)) drafts.current = { clinician: drafts.current.clinician };
    else reloadCase(); // the review comes back from this browser
  };

  // A colleague may have submitted the imaging results since the page was opened. The review is left as it is typed.
  const checkForResults = async () => {
    setBusy("checking");
    setError(null);
    try {
      await saves.flush(); // what this page has of the other forms goes first
      const now = await loadWomanCase(screeningUuid);
      refreshAround((w) => withFresh(w, now, "clinician"));
      setChecked(checkedNote(now.submitted.imaging?.observations ?? {}, new Date()));
    } catch (err) {
      if (err instanceof OutsideArea) reloadCase();
      else setError(signInEnded(err) ? SIGN_IN_ENDED : "The case could not be read again. Check your connection, then try again.");
    } finally {
      setBusy(null);
    }
  };

  const submit = async (formKey: ClinicianFormKey, view: FormView, leaving?: "remove" | "keep") => {
    setAsking(null);
    setBusy("saving");
    setError(null);
    setNotice(null);
    const result = await saves.submit(formKey, view, leaving);
    setBusy(null);
    // The case was read afresh meanwhile: an earlier try had gone in after all, and the page says so.
    if (!result) return;
    if (!result.ok) {
      if (result.leaving) {
        setAsking({ formKey, view, leaving: result.leaving });
        return;
      }
      setError(result.message, { form: formKey, stale: result.stale });
      const { imagingNow } = result;
      // With the imaging form gone altogether the case is read afresh; a review typed so far comes back from this browser.
      if (result.stale || imagingNow === null) reloadCase();
      else if (imagingNow) {
        refreshAround((w) => withSaved(w, "imaging", imagingNow));
        casesChanged();
      }
      return;
    }
    if (result.warning) setNotice(result.warning, "warning");
    else setNotice(savedText(caseId, formKey));
    // What is on screen is now older than Avni. Drop it and load afresh, so the form redraws from
    // the saved visit and a second save cannot be built from, or sent to, what was there before.
    // If that load finds nothing left pending, it offers to mark the case complete.
    setAskComplete({ load: reload + 1, pressed: false });
    reloadCase();
    // A first submit moves on to the step that follows; an update stays where it is.
    const first = statusOf(formKey) !== "submitted";
    if (first && formKey === "assessment") setStep("imaging");
    if (first && formKey === "imaging" && statusOf("clinician") !== "submitted") setStep("clinician");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const formStep = (formKey: ClinicianFormKey) => {
    const submitted = woman.submitted[formKey];
    const kept = restorableDraft(loadDraft(window.localStorage, scope, screeningUuid, formKey), submitted);
    let visit = (drafts.current[formKey] ??= {
      uuid: submitted?.ID ?? woman.booked[formKey]?.ID ?? `new-${formKey}`,
      encounterType: BREAST_VISITS[formKey].name,
      encounterDateTime: rulesDate(woman.screening, submitted, new Date()),
    });
    // The first automatic save makes the visit. The rules know it as this one from then on, or they would read its own
    // answers as those of an earlier visit.
    if (submitted && visit.uuid !== submitted.ID) visit = drafts.current[formKey] = { ...visit, uuid: submitted.ID };
    const status = statusOf(formKey);
    const saving = { form: formKey, status, auto: autosaved[formKey], changed: changed[formKey] };
    const hasChanges = kept !== null || !!changed[formKey]?.unsaved;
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
        // A new form kept from before her institution was filled in for her gets it now.
        initialAnswers={kept ? withHospital(woman, formKey, kept.answers) : opened.kept}
        // Answers a form in progress was left with, never sent: opening it sends them, with no further change needed.
        startsChanged={!!kept && status !== "submitted" && formKey !== "clinician"}
        placesOf={woman.placesOf}
        placesFailed={woman.placesFailed}
        submitLabel={status === "submitted" ? "Update" : CLINICIAN_FORMS[formKey].submit}
        about={caseLine(caseId, obs[BREAST_OBS.age])}
        savedNote={savedNote({ ...saving, copy: kept, savedOn: submitted?.audit?.["Last modified at"] })}
        // No draft button: every change is kept in this browser as it is made, and sent to Avni soon after (caseSaves.ts).
        // A submitted form offers Update once an answer differs from it, here or in a copy brought back.
        submitHidden={!submitShown(status, hasChanges)}
        discard={
          status === "draft" || (status === "submitted" && hasChanges)
            ? { label: status === "draft" ? "Discard draft" : "Discard changes", onClick: () => setToDiscard(formKey), disabled: held }
            : null
        }
        submitBlocked={reviewHeld(saving, imagingObs, checked)}
        blockedAction={{ label: busy === "checking" ? "Checking…" : "Check for results", onClick: () => void checkForResults(), disabled: busy !== null }}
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
              {outcomeCanChange && (
                <Alert severity="warning" sx={{ mt: 1.5 }}>
                  {outcomeCanChange}
                </Alert>
              )}
            </Card>
          ) : (
            offScreen && <LeavingNote leaving={offScreen} screeningChange={screeningChange(woman.screening)} />
          )
        }
        readOnly={false}
        submitting={busy === "saving"}
        held={busy === "booking"}
        error={error?.text ?? formWarning(saving)}
        errorAction={
          saving.auto?.state === "conflict"
            ? { label: "Open the form again", onClick: () => reloadCase(), disabled: held }
            : error && asides[formKey]
              ? { label: "See your answers", onClick: () => window.scrollTo({ top: 0, behavior: "smooth" }), disabled: false }
              : null
        }
        onChange={(view) => noteChange(formKey, view)}
        onUploadingChange={setUploading}
        onSubmit={(view) => void submit(formKey, view)}
      />
    );
  };

  const goTo = (next: Step) => {
    if (held && next !== step) return;
    void saves.flush();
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
                <PillButton variant="filled" disabled={busy !== null || !!completeHeld} onClick={() => setAskComplete({ load: reload, pressed: true })}>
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
        {woman.earlier.map((e) => (
          <Alert
            key={e.screeningUuid}
            severity="warning"
            sx={{ mt: 1.5 }}
            action={
              <Button component={RouterLink} to={breastSubjectPath(e.screeningUuid)} color="inherit" size="small" disabled={held} sx={{ whiteSpace: "nowrap" }}>
                Open that case
              </Button>
            }
          >
            {earlierNote(e, hospital)}
          </Alert>
        ))}
        {[...caseNotes(imagingObs, clinicianObs), overSubmittedNote(woman.submitted.imaging, formBehind(woman, "imaging"))].map(
          (note) =>
            note && (
              <Alert key={note} severity="warning" sx={{ mt: 1.5 }}>
                {note}
              </Alert>
            ),
        )}
        {reviewUnbooked(woman) && (
          <Alert
            severity="warning"
            sx={{ mt: 1.5 }}
            action={
              <Button color="inherit" size="small" disabled={held} onClick={() => void bookVisit()} sx={{ whiteSpace: "nowrap" }}>
                {busy === "booking" ? "Booking…" : "Book the visit"}
              </Button>
            }
          >
            No clinician visit is booked for this case, so the phone does not show her as due for the review.
          </Alert>
        )}
      </Card>

      {CLINICIAN_FORM_KEYS.map((formKey) => {
        const aside = asides[formKey];
        return (
          aside && (
            <AsideAlert
              key={formKey}
              title={CLINICIAN_FORMS[formKey].title}
              note={asideNote(formKey, aside, user?.username ?? "")}
              whole={!!aside.mixed || (!!aside.rest && aside.anew === undefined)}
              rows={asideRows(woman, formKey, aside)}
              disabled={held}
              onPutBack={() => putBack(formKey)}
              onDismiss={() => {
                saves.dismiss(formKey);
                clearError(formKey);
              }}
            />
          )
        );
      })}

      {notice && (
        <Alert severity={notice.tone} sx={{ mb: 2 }}>
          {notice.text}
        </Alert>
      )}
      {/* On a form step, the form shows its own errors; Mark case complete's show here. */}
      {error && step === "responses" && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error.text}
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
              disabled={!on && held}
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
            <PillButton variant="filled" disabled={held} onClick={() => goTo("assessment")}>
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

      <UploadingDialog
        files={leaving.state === "blocked" ? uploading : 0}
        doing="leave"
        update={step !== "responses" && statusOf(step) === "submitted"}
        onStay={() => leaving.reset?.()}
        onGo={() => leaving.proceed?.()}
      />
      <LeavingDialog
        leaving={asking?.leaving ?? null}
        update={!!asking && statusOf(asking.formKey) === "submitted"}
        screeningChange={screeningChange(woman.screening)}
        onAnswer={(answer) => asking && void submit(asking.formKey, asking.view, answer)}
        onClose={() => setAsking(null)}
      />
      <DiscardDialog
        question={
          toDiscard &&
          discardQuestion(toDiscard, {
            status: statusOf(toDiscard) === "submitted" ? "submitted" : "draft",
            saved: woman.submitted[toDiscard],
            behind: formBehind(woman, toDiscard),
            caseId,
            me: user?.username ?? "",
          })
        }
        busy={busy === "discarding"}
        onDiscard={() => toDiscard && void discard(toDiscard)}
        onClose={() => setToDiscard(null)}
      />
      <CompleteDialog
        // Not offered by itself while the final diagnosis has to be looked at (caseNotes says why); the button still opens it.
        open={
          askComplete?.load === reload &&
          (askComplete.pressed || !diagnosisToCheck(imagingObs, clinicianObs)) &&
          ready &&
          !unsavedForm &&
          !held
        }
        caseId={caseId}
        finalDiagnosis={codedAnswerName(clinicianObs[REVIEW_OBS.finalDiagnosis]) ?? null}
        biopsyResult={codedAnswerName(imagingObs[IMAGING_OBS.biopsyResult]) ?? null}
        closing={closingNote({ newest: woman.nextReferralAt === null, earlierOpen: woman.earlier.length > 0 })}
        onClose={() => setAskComplete(null)}
        onComplete={() => askComplete && void saves.during(markComplete)}
      />
    </Box>
  );
}
