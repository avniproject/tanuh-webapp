import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useRef } from "react";
import { CR } from "@/theme/tokens";
import type { DiscardQuestion } from "./discard";
import { PillButton } from "./ui";

/** Asked before changes or a draft are discarded (discard.ts). Stays open, and cannot be closed, while Avni is asked to drop a draft. */
export function DiscardDialog({
  question,
  busy,
  onDiscard,
  onClose,
}: {
  question: DiscardQuestion | null;
  busy: boolean;
  onDiscard: () => void;
  onClose: () => void;
}) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(question);
  if (question) last.current = question;
  const asked = last.current;
  if (!asked) return null;
  return (
    <Dialog open={question !== null} onClose={() => !busy && onClose()} aria-labelledby="breast-discard-title" maxWidth="sm" fullWidth>
      <DialogTitle id="breast-discard-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {asked.title}
      </DialogTitle>
      <DialogContent>
        {asked.text.map((line) => (
          <Typography key={line} sx={{ mb: 1, fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
            {line}
          </Typography>
        ))}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", rowGap: 1 }}>
        <PillButton onClick={onDiscard} disabled={busy}>
          {busy ? "Discarding…" : asked.button}
        </PillButton>
        <PillButton variant="filled" onClick={onClose} disabled={busy}>
          Go back
        </PillButton>
      </DialogActions>
    </Dialog>
  );
}
