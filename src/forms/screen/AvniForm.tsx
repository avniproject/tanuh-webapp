import { Alert, Box, Button, ButtonBase, Stack, Typography } from "@mui/material";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { Answers, FieldValue, Row } from "@/forms/engine/answers";
import type { ElementDef, FormDef, PageDef } from "@/forms/engine/formDef";
import { childrenOf, isQuestionGroup, keyValue } from "@/forms/engine/formDef";
import { evaluate, formProgress, misformedAnswers, missingMandatory, sectionProgress, type FormView } from "@/forms/engine/formState";
import { isVisible, statusKey, type Subject, type VisitDraft } from "@/forms/engine/ruleRunner";
import { uploadsEnabled } from "@/api/mediaUpload";
import { CR } from "@/theme/tokens";
import { applyUpdate, uploadingNote, withNewRow, withoutRow, withRowChange, type FieldUpdate } from "./fieldUpdate";
import { Field, type PlaceOption } from "./fields";

/** What the page offers beside a message in the bar at the foot of the form. */
interface BarAction {
  label: string;
  onClick: () => void;
  disabled: boolean;
}

interface Props {
  form: FormDef;
  subject: Subject;
  draft: VisitDraft;
  initialAnswers: Answers;
  /** The initial answers hold changes not saved yet, so they are told to `onChange` at once, before any new change. */
  startsChanged?: boolean;
  placesOf: (element: ElementDef) => PlaceOption[];
  placesFailed: boolean;
  submitLabel: string;
  /** Over the progress bar, always in view: whose form it is. */
  about: string;
  /** Under the progress bar: "Draft saved in this browser", "Submitted on 23 Nov 2026", … */
  savedNote: string | null;
  /** The clinician may read the form but not save it. */
  readOnly: boolean;
  submitting: boolean;
  /** The page is doing something with the case that ends in drawing this form again, so nothing can be changed meanwhile. */
  held?: boolean;
  error: string | null;
  /** Beside that error: what helps. */
  errorAction?: BarAction | null;
  /** Every change, with the form's computed values written in (`view.answers`): the page keeps the draft. */
  onChange: (view: FormView) => void;
  onSubmit: (view: FormView) => void;
  /** Why the form cannot be submitted yet, though its draft is kept. Shown in place of a submit. */
  submitBlocked?: string | null;
  /** Beside that reason: a way to look whether it still holds. */
  blockedAction?: BarAction;
  /** No submit button for now: a submitted form offers Update only once an answer is changed. */
  submitHidden?: boolean;
  /** Beside the submit button: a way to take back what was entered. */
  discard?: BarAction | null;
  /** Shown above the sections: something the page works out for this form. */
  header?: React.ReactNode;
  /** Shown under a question, for what the page adds to it: the self-examination video under its question. */
  below?: (element: ElementDef, value: FieldValue | undefined) => React.ReactNode;
  /** How many files are uploading, each time that changes, so the page can hold step changes and leaving. */
  onUploadingChange?: (count: number) => void;
}

const barButton = (action: BarAction | null | undefined) =>
  action && (
    <Button color="inherit" size="small" onClick={action.onClick} disabled={action.disabled} sx={{ whiteSpace: "nowrap" }}>
      {action.label}
    </Button>
  );

const sectionId = (page: PageDef): string => `section-${page.uuid}`;
const NO_PLACES: PlaceOption[] = [];

function Section({
  index,
  page,
  notApplicable,
  children,
}: {
  index: number;
  page: PageDef;
  notApplicable: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box
      component="section"
      id={sectionId(page)}
      aria-labelledby={`${sectionId(page)}-title`}
      sx={{
        bgcolor: CR.surface,
        border: `1px solid ${CR.border}`,
        borderRadius: CR.radius.card,
        p: { xs: 2, sm: 3 },
        scrollMarginTop: 96,
      }}
    >
      <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mb: notApplicable ? 0.5 : 1 }}>
        <Box
          aria-hidden
          sx={{
            width: 30,
            height: 30,
            borderRadius: "50%",
            bgcolor: notApplicable ? CR.divider : CR.selected,
            color: notApplicable ? CR.textSecondary : CR.heading,
            display: "grid",
            placeItems: "center",
            fontFamily: CR.font,
            fontSize: 13,
            fontWeight: 600,
            flexShrink: 0,
          }}
        >
          {index}
        </Box>
        <Typography
          id={`${sectionId(page)}-title`}
          component="h3"
          sx={{ fontFamily: CR.font, fontSize: 18, fontWeight: 600, color: notApplicable ? CR.textSecondary : CR.heading }}
        >
          {page.name}
        </Typography>
      </Stack>
      {notApplicable ? (
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          Not applicable. None of these questions apply, going by the answers so far.
        </Typography>
      ) : (
        children
      )}
    </Box>
  );
}

/**
 * A form drawn from its Avni definition: scrollable sections with a section list, the form's own
 * show/hide rules run on every change, and a bar at the foot with progress and the submit button.
 */
export function AvniForm({
  form,
  subject,
  draft,
  initialAnswers,
  startsChanged = false,
  placesOf,
  placesFailed,
  submitLabel,
  about,
  savedNote,
  readOnly,
  submitting,
  held = false,
  error,
  errorAction,
  onChange,
  onSubmit,
  submitBlocked,
  blockedAction,
  submitHidden = false,
  discard,
  header,
  below,
  onUploadingChange,
}: Props) {
  // What was given to a question that is hidden now is held here too, so it comes back with its question (formState.ts, kept).
  const [given, setGiven] = useState<Answers>(initialAnswers);
  const [attempted, setAttempted] = useState(false);
  const view = useMemo(() => evaluate(form, given, subject, draft), [form, given, subject, draft]);
  const missing = useMemo(() => missingMandatory(form, view.statuses, view.answers), [form, view]);
  const missingKeys = useMemo(() => new Set(missing.map((m) => statusKey(m.element.uuid, m.row))), [missing]);
  const progress = formProgress(form, view);
  const sections = form.pages.map((page) => ({ page, progress: sectionProgress(form, page, view) }));

  // The first render only shows what was loaded; a change after that is the clinician's.
  const touched = useRef(startsChanged);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    if (touched.current) onChangeRef.current(view);
  }, [view]);

  // A change is made to the answers as they stand then, not as they were drawn: an upload finishes in its own time (fieldUpdate.ts).
  // PE-414: a choice its question no longer offers is dropped from what is held too, so it does not come back later.
  const change = (to: (current: Answers) => Answers) => {
    touched.current = true;
    setGiven((current) => evaluate(form, to(current), subject, draft).kept);
  };
  const set = (conceptUuid: string, value: FieldUpdate) =>
    change((a) => ({ ...a, [conceptUuid]: applyUpdate(a[conceptUuid] as FieldValue | undefined, value) }));
  const rowsOf = (group: ElementDef): Row[] => (view.answers[group.concept.uuid] as Row[] | undefined) ?? [];
  const setRow = (group: ElementDef, index: number, conceptUuid: string, value: FieldUpdate) =>
    change((a) => withRowChange(a, group.concept.uuid, index, conceptUuid, value));

  // PE-317: a file is on the form only once its upload has finished. Until then nothing may save the
  // form or take it off the screen, or the file is left in storage with nothing pointing to it.
  const uploads = useRef(new Set<AbortController>());
  const [uploading, setUploading] = useState(0);
  const trackUpload = (upload: AbortController, going: boolean) => {
    if (going) uploads.current.add(upload);
    else uploads.current.delete(upload);
    setUploading(uploads.current.size);
  };
  const onUploadingRef = useRef(onUploadingChange);
  onUploadingRef.current = onUploadingChange;
  useEffect(() => onUploadingRef.current?.(uploading), [uploading]);
  // A form taken off the screen has no place for a file any more, so what is on its way is cancelled. One whose question
  // is only hidden goes on: the form holds its answer.
  useEffect(() => {
    const going = uploads.current;
    return () => {
      going.forEach((upload) => upload.abort());
      onUploadingRef.current?.(0);
    };
  }, []);
  const stillUploading = uploadingNote(uploading);

  // Typed answers that break their question's pattern or range, in question-group rows too.
  const misformed = misformedAnswers(form, view.statuses, view.answers);
  const submit = () => {
    if (submitBlocked || uploading) return;
    setAttempted(true);
    if (misformed.length) {
      const first = form.pages.find((p) => p.elements.some((e) => e.uuid === misformed[0].element.uuid));
      if (first) document.getElementById(sectionId(first))?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (missing.length) {
      const first = form.pages.find((p) => p.elements.some((e) => e.uuid === missing[0].element.uuid));
      if (first) document.getElementById(sectionId(first))?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    onSubmit(view);
  };

  const locked = readOnly || submitting || held;
  const field = (element: ElementDef, group?: ElementDef, row?: number) => {
    if (!isVisible(view.statuses, element, row)) return null;
    const value = group
      ? rowsOf(group)[row!]?.[element.concept.uuid]
      : (view.answers[element.concept.uuid] as FieldValue | undefined);
    return (
      <Field
        key={statusKey(element.uuid, row)}
        id={`q-${statusKey(element.uuid, row)}`}
        element={element}
        value={value}
        status={view.statuses.get(statusKey(element.uuid, row))}
        disabled={locked}
        places={element.concept.dataType === "Location" ? placesOf(element) : NO_PLACES}
        placesFailed={placesFailed}
        required={attempted && missingKeys.has(statusKey(element.uuid, row))}
        onChange={(v) => (group ? setRow(group, row!, element.concept.uuid, v) : set(element.concept.uuid, v))}
        onUploading={trackUpload}
      />
    );
  };

  const group = (element: ElementDef) => {
    if (!isVisible(view.statuses, element)) return null;
    const rows = rowsOf(element);
    const kids = childrenOf(form, element);
    const repeatable = keyValue(element, "repeatable") === true;
    return (
      <Box key={element.uuid} sx={{ py: 1.5 }} data-field={element.uuid}>
        <Typography sx={{ mb: 1, fontFamily: CR.font, fontSize: 15, fontWeight: 500, color: CR.text }}>
          {element.name}
        </Typography>
        <Stack spacing={1.5}>
          {rows.map((_, i) => (
            <Box
              key={i}
              sx={{ border: `1px solid ${CR.border}`, borderRadius: CR.radius.panel, bgcolor: CR.hover, px: 2, py: 1 }}
            >
              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <Typography sx={{ fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.textSecondary }}>
                  Record {i + 1}
                </Typography>
                {!readOnly && (
                  <ButtonBase
                    disabled={locked}
                    onClick={() => change((a) => withoutRow(a, element.concept.uuid, i))}
                    sx={{
                      px: 1.5,
                      py: 0.5,
                      borderRadius: CR.radius.pill,
                      fontFamily: CR.font,
                      fontSize: 13,
                      color: CR.error,
                      "&.Mui-disabled": { opacity: 0.55 },
                    }}
                  >
                    Remove
                  </ButtonBase>
                )}
              </Stack>
              {kids.map((k) => field(k, element, i))}
            </Box>
          ))}
        </Stack>
        {!readOnly && (repeatable || rows.length === 0) && (
          <ButtonBase
            disabled={locked}
            onClick={() => change((a) => withNewRow(a, element.concept.uuid))}
            sx={{
              mt: 1.5,
              px: 2,
              height: 38,
              borderRadius: CR.radius.input,
              border: `1.5px dashed ${CR.brand}`,
              fontFamily: CR.font,
              fontSize: 14,
              fontWeight: 600,
              color: CR.brandPressed,
              "&:focus-visible": { outline: `2px solid ${CR.brand}`, outlineOffset: 2 },
              "&.Mui-disabled": { opacity: 0.55 },
            }}
          >
            {rows.length ? "Add another record" : "Add a record"}
          </ButtonBase>
        )}
      </Box>
    );
  };

  return (
    <Box>
      <Stack direction={{ xs: "column", md: "row" }} spacing={2.5} alignItems="flex-start">
        <Box
          component="nav"
          aria-label="Sections"
          sx={{
            width: { xs: "100%", md: 240 },
            flexShrink: 0,
            position: { md: "sticky" },
            top: { md: 96 },
            // Stays clear of the submit bar on a short window: the list scrolls inside itself.
            maxHeight: { md: "calc(100vh - 230px)" },
            overflowY: { md: "auto" },
            bgcolor: CR.surface,
            border: `1px solid ${CR.border}`,
            borderRadius: CR.radius.card,
            p: 1.5,
          }}
        >
          <Typography sx={{ px: 1, pb: 1, fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.textSecondary }}>
            Sections
          </Typography>
          {sections.map(({ page, progress: p }) => {
            const complete = !p.notApplicable && p.total > 0 && p.done === p.total;
            return (
              <ButtonBase
                key={page.uuid}
                onClick={() => document.getElementById(sectionId(page))?.scrollIntoView({ behavior: "smooth", block: "start" })}
                sx={{
                  width: "100%",
                  justifyContent: "flex-start",
                  gap: 1,
                  px: 1,
                  py: 0.9,
                  borderRadius: "12px",
                  textAlign: "left",
                  "&:hover": { bgcolor: CR.navHover },
                  "&:focus-visible": { outline: `2px solid ${CR.brand}`, outlineOffset: 2 },
                }}
              >
                <Box
                  aria-hidden
                  sx={{
                    width: 18,
                    height: 18,
                    borderRadius: "50%",
                    flexShrink: 0,
                    display: "grid",
                    placeItems: "center",
                    fontSize: 11,
                    fontWeight: 700,
                    color: "#fff",
                    bgcolor: complete ? CR.brand : "transparent",
                    border: `1.5px solid ${complete ? CR.brand : CR.inputBorder}`,
                  }}
                >
                  {complete ? "✓" : ""}
                </Box>
                <Typography
                  sx={{
                    flexGrow: 1,
                    fontFamily: CR.font,
                    fontSize: 13.5,
                    lineHeight: 1.3,
                    color: p.notApplicable ? CR.textMuted : CR.textTertiary,
                  }}
                >
                  {page.name}
                </Typography>
                <Typography sx={{ fontFamily: CR.font, fontSize: 12, color: CR.textSecondary, whiteSpace: "nowrap" }}>
                  {p.notApplicable ? "N/A" : p.total === 0 ? "Optional" : `${p.done}/${p.total}`}
                </Typography>
              </ButtonBase>
            );
          })}
        </Box>

        {/* The sections fill the width left of the section list, so the panel's right edge meets the cards above. */}
        <Stack spacing={2} sx={{ flexGrow: 1, minWidth: 0, width: "100%" }}>
          {header}
          {sections.map(({ page, progress: p }, i) => (
            <Section key={page.uuid} index={i + 1} page={page} notApplicable={p.notApplicable}>
              {page.elements
                .filter((e) => !e.parentUuid)
                .map((e) =>
                  isQuestionGroup(e) ? (
                    group(e)
                  ) : (
                    <Fragment key={e.uuid}>
                      {field(e)}
                      {below && isVisible(view.statuses, e) && below(e, view.answers[e.concept.uuid] as FieldValue | undefined)}
                    </Fragment>
                  ),
                )}
              {/* PE-317: a section that holds only uploads is not left as a bare heading when uploads are off. */}
              {!uploadsEnabled() && page.elements.every((e) => e.concept.dataType === "File") && (
                <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
                  File uploads are switched off for this site.
                </Typography>
              )}
            </Section>
          ))}
        </Stack>
      </Stack>

      <Box
        sx={{
          position: "sticky",
          bottom: 16,
          mt: 3,
          bgcolor: CR.surface,
          border: `1px solid ${CR.border}`,
          borderRadius: CR.radius.card,
          boxShadow: CR.shadow,
          px: { xs: 2, sm: 3 },
          py: 1.75,
          zIndex: 2,
        }}
      >
        {error && (
          <Alert severity="error" sx={{ mb: 1.25 }} action={barButton(errorAction)}>
            {error}
          </Alert>
        )}
        {submitBlocked && (
          <Alert severity="info" sx={{ mb: 1.25 }} action={barButton(blockedAction)}>
            {submitBlocked}
          </Alert>
        )}
        {stillUploading && (
          <Alert severity="info" sx={{ mb: 1.25 }} data-testid="form-uploading">
            {stillUploading}
          </Alert>
        )}
        {attempted && misformed.length > 0 && (
          <Alert severity="error" sx={{ mb: 1.25 }}>
            {misformed.length === 1
              ? "One answer is not in the expected format or range; it is marked in the form."
              : `${misformed.length} answers are not in the expected format or range; they are marked in the form.`}
          </Alert>
        )}
        {attempted && missing.length > 0 && (
          <Alert severity="error" sx={{ mb: 1.25 }}>
            {missing.length === 1 ? "1 required answer is missing. It is marked in the form." : `${missing.length} required answers are missing. They are marked in the form.`}
          </Alert>
        )}
        <Stack direction={{ xs: "column", sm: "row" }} spacing={2} alignItems={{ sm: "center" }}>
          <Box sx={{ flexGrow: 1, minWidth: 0 }}>
            <Typography sx={{ mb: 0.75, fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.text }}>{about}</Typography>
            <Box
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              aria-label="Required answers given"
              sx={{ height: 6, borderRadius: 3, bgcolor: CR.divider, overflow: "hidden" }}
            >
              <Box
                sx={{
                  height: "100%",
                  width: `${progress.total ? (progress.done / progress.total) * 100 : 100}%`,
                  bgcolor: CR.brand,
                  transition: "width .2s",
                }}
              />
            </Box>
            <Typography sx={{ mt: 0.75, fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>
              {/* One piece of text: with the page translated by the browser, one that comes and goes beside others breaks it. */}
              {`${progress.done} of ${progress.total} required answered${savedNote ? ` · ${savedNote}` : ""}`}
            </Typography>
          </Box>
          {!readOnly && discard && (
            <Button size="large" onClick={discard.onClick} disabled={discard.disabled} sx={{ whiteSpace: "nowrap" }}>
              {discard.label}
            </Button>
          )}
          {!readOnly && !submitHidden && (
            <Button
              variant="contained"
              size="large"
              disableElevation
              onClick={submit}
              disabled={submitting || held || !!submitBlocked || uploading > 0}
              sx={{ whiteSpace: "nowrap" }}
            >
              {submitting ? "Saving…" : submitLabel}
            </Button>
          )}
        </Stack>
      </Box>
    </Box>
  );
}
