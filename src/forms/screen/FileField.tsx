import { Box, ButtonBase, LinearProgress, Stack, Typography } from "@mui/material";
import axios from "axios";
import { lazy, Suspense, useRef, useState } from "react";
import { getSignedMediaUrl, evictSignedMediaUrl } from "@/api/media";
import { UPLOAD_HINT, extensionOf, uploadErrorMessage, uploadFile, uploadRefusal } from "@/api/mediaUpload";
import type { FieldValue } from "@/forms/engine/answers";
import type { ElementDef } from "@/forms/engine/formDef";
import { uploadKindOf } from "@/forms/screen/uploadKind";
import { describeRemoved } from "@/breast/dicomClean";
import { failureLine, zoneNote } from "@/forms/screen/uploadNotes";
import { withFile, withoutFile, type FieldUpdate } from "@/forms/screen/fieldUpdate";
import { CR } from "@/theme/tokens";

// PE-317: a file question. Files go to storage as soon as they are chosen and the answer is the
// list of their stored links, so "Save draft" and "Submit" only have links to send.

// The viewer is fetched only when a mammogram is opened: most visits to the form never need it.
const DicomViewer = lazy(() => import("@/breast/DicomViewer").then((m) => ({ default: m.DicomViewer })));

interface Sending {
  key: number;
  fraction: number;
  /** Cancels this upload. */
  cancel: AbortController;
}

/** A file's size in the unit that reads sensibly: a 409-byte report is not "0.0 MB". */
const sizeText = (bytes: number): string =>
  bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : bytes >= 1000 ? `${Math.round(bytes / 1000)} KB` : `${bytes} bytes`;

export interface FileFieldProps {
  element: ElementDef;
  value: FieldValue | undefined;
  /** Takes a change worked out from the answer as it stands, since an upload finishes in its own time. */
  onChange: (value: FieldUpdate) => void;
  disabled: boolean;
  id: string;
  /** Told when an upload starts (+1) and ends (-1), so the form can hold saves until it is in. */
  onUploading?: (delta: 1 | -1) => void;
}

export function FileField({ element, value, onChange, disabled, id, onUploading }: FileFieldProps) {
  const kind = uploadKindOf(element);
  const links = Array.isArray(value) ? value : [];
  const input = useRef<HTMLInputElement>(null);
  const nextKey = useRef(0);
  const [sending, setSending] = useState<Sending[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  // Sizes are known only for files added in this sitting; storage is not asked for the others.
  const [sizes, setSizes] = useState<Record<string, number>>({});
  const [over, setOver] = useState(false);
  // What the browser took out of DICOM files added in this sitting, so the person uploading sees it happened.
  const [cleaned, setCleaned] = useState<string[]>([]);
  /** The file open in the viewer, by its place in the list. */
  const [viewing, setViewing] = useState<number | null>(null);

  /** A failure stays on screen until dismissed, so a later file cannot hide it. */
  const report = (message: string) => setProblems((p) => (p.includes(message) ? p : [...p, message]));

  const add = (files: File[]) => {
    files.forEach((file, index) => {
      const refusal = uploadRefusal(file, kind);
      if (refusal) {
        report(failureLine(index, files.length, refusal));
        return;
      }
      const key = ++nextKey.current;
      const cancel = new AbortController();
      setSending((s) => [...s, { key, fraction: 0, cancel }]);
      onUploading?.(1);
      uploadFile(file, {
        kind,
        signal: cancel.signal,
        onProgress: (fraction) => setSending((s) => s.map((x) => (x.key === key ? { ...x, fraction } : x))),
      })
        .then(({ link, removed }) => {
          setSizes((s) => ({ ...s, [link]: file.size }));
          if (removed.length) setCleaned((c) => [...new Set([...c, ...removed])]);
          onChange(withFile(link));
        })
        .catch((err: unknown) => {
          const message = uploadErrorMessage(err);
          if (message) report(failureLine(index, files.length, message));
        })
        .finally(() => {
          setSending((s) => s.filter((x) => x.key !== key));
          onUploading?.(-1);
        });
    });
  };

  const remove = (link: string) => onChange(withoutFile(link));

  // The stored link cannot be opened by itself: Avni signs it for two minutes at a time, so it is
  // signed at the click. The tab is opened first, in the click, or the browser blocks it.
  const open = (link: string) => {
    const tab = window.open("", "_blank");
    evictSignedMediaUrl(link);
    getSignedMediaUrl(link)
      .then((signed) => {
        if (tab) tab.location.href = signed;
      })
      .catch(() => {
        tab?.close();
        report("The file could not be opened. Try again; if it fails again, report it.");
      });
  };

  return (
    <Box>
      {!disabled && (
        <Stack
          direction="row"
          alignItems="center"
          spacing={2}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            add([...e.dataTransfer.files]);
          }}
          sx={{
            px: 2,
            py: 1.5,
            border: `1.5px dashed ${over ? CR.brand : CR.inputBorder}`,
            borderRadius: CR.radius.panel,
            bgcolor: over ? CR.selected : CR.surface,
          }}
        >
          <Box sx={{ flex: 1 }}>
            <Typography sx={{ fontFamily: CR.font, fontSize: 14, fontWeight: 600, color: CR.text }}>Drop files here</Typography>
            <Typography sx={{ fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>{UPLOAD_HINT[kind]}</Typography>
          </Box>
          <ButtonBase
            onClick={() => input.current?.click()}
            sx={{
              px: 2,
              minHeight: 36,
              borderRadius: CR.radius.pill,
              border: `1.5px solid ${CR.brand}`,
              color: CR.brandPressed,
              fontFamily: CR.font,
              fontSize: 14,
              fontWeight: 600,
              "&:focus-visible": { outline: `2px solid ${CR.brand}`, outlineOffset: 2 },
            }}
          >
            Choose files
          </ButtonBase>
          <input
            ref={input}
            id={id}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              add([...(e.target.files ?? [])]);
              // The same file can be chosen again after it was removed.
              e.target.value = "";
            }}
          />
        </Stack>
      )}
      <Stack spacing={0.75} sx={{ mt: links.length || sending.length ? 1 : 0 }}>
        {links.map((link, i) => (
          <Stack
            key={link}
            direction="row"
            alignItems="center"
            spacing={1.5}
            sx={{ px: 1.5, py: 1, border: `1px solid ${CR.border}`, borderRadius: CR.radius.input }}
          >
            <Box
              sx={{
                px: 0.75,
                borderRadius: "4px",
                bgcolor: CR.tableHead,
                fontFamily: CR.font,
                fontSize: 11,
                fontWeight: 700,
                color: CR.textSecondary,
              }}
            >
              {(extensionOf(link) ?? "file").toUpperCase()}
            </Box>
            <Typography sx={{ flex: 1, fontFamily: CR.font, fontSize: 14, fontWeight: 500, color: CR.text }}>
              File {i + 1}
              <Box component="span" sx={{ fontWeight: 400, fontSize: 13, color: CR.textSecondary }}>
                {sizes[link] ? ` · ${sizeText(sizes[link])} · uploaded` : " · uploaded"}
              </Box>
            </Typography>
            {extensionOf(link) === "dcm" && (
              <ButtonBase onClick={() => setViewing(i)} sx={{ fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.brandPressed }}>
                View
              </ButtonBase>
            )}
            <ButtonBase
              onClick={() => open(link)}
              sx={{ fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.brandPressed }}
            >
              {extensionOf(link) === "dcm" ? "Download" : "Open"}
            </ButtonBase>
            {!disabled && (
              <ButtonBase
                onClick={() => remove(link)}
                aria-label={`Remove file ${i + 1}`}
                sx={{ fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.error }}
              >
                Remove
              </ButtonBase>
            )}
          </Stack>
        ))}
        {sending.map((s) => (
          <Box key={s.key} sx={{ px: 1.5, py: 1, border: `1px solid ${CR.border}`, borderRadius: CR.radius.input }}>
            <Stack direction="row" alignItems="center" sx={{ mb: 0.5 }}>
              <Typography sx={{ flex: 1, fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>
                Uploading… {Math.round(s.fraction * 100)}%
              </Typography>
              <ButtonBase
                onClick={() => s.cancel.abort()}
                aria-label="Cancel this upload"
                sx={{ fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.brandPressed }}
              >
                Cancel
              </ButtonBase>
            </Stack>
            <LinearProgress variant="determinate" value={s.fraction * 100} aria-label="Upload progress" />
          </Box>
        ))}
      </Stack>
      {problems.map((message) => (
        <Typography key={message} role="alert" sx={{ mt: 0.5, fontFamily: CR.font, fontSize: 13, color: CR.error }}>
          {message}
        </Typography>
      ))}
      {problems.length > 0 && (
        <ButtonBase onClick={() => setProblems([])} sx={{ mt: 0.25, fontFamily: CR.font, fontSize: 13, fontWeight: 600, color: CR.brandPressed }}>
          Dismiss {problems.length === 1 ? "message" : "messages"}
        </ButtonBase>
      )}
      {viewing !== null && links[viewing] && (
        <Suspense fallback={null}>
          <DicomViewer
            title={`${element.name} · file ${viewing + 1}`}
            // Signed afresh at the click, and fetched without the Avni sign-in header, which storage would refuse.
            load={async () => {
              evictSignedMediaUrl(links[viewing]);
              const signed = await getSignedMediaUrl(links[viewing]);
              return (await axios.get<ArrayBuffer>(signed, { responseType: "arraybuffer" })).data;
            }}
            onClose={() => setViewing(null)}
          />
        </Suspense>
      )}
      {cleaned.length > 0 && (
        <Typography role="status" sx={{ mt: 0.5, fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>
          Removed from the file before upload: {describeRemoved(cleaned)}. The image is unchanged.
        </Typography>
      )}
      {disabled && links.length === 0 && (
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>No file added</Typography>
      )}
      {/* Only where files can be added: it describes what happens at upload, not what happened to files already stored. */}
      {!disabled && (
        <Typography sx={{ mt: 0.75, fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>{zoneNote(kind)}</Typography>
      )}
    </Box>
  );
}
