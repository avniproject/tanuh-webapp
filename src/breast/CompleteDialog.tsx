import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { Line } from "@/forms/readonly/FormAnswers";
import { CR } from "@/theme/tokens";
import { PillButton } from "./ui";

/**
 * Offered after a form is submitted or updated and nothing on the case is left pending, and asked by the
 * header's own button. Marking the case complete is still the user's own statement; "Not now" leaves it
 * open. It shows the diagnosis the case closes on, beside a biopsy result that may have come in since.
 */
export function CompleteDialog({
  open,
  caseId,
  finalDiagnosis,
  biopsyResult,
  closing,
  onComplete,
  onClose,
}: {
  open: boolean;
  caseId: string | null;
  finalDiagnosis: string | null;
  biopsyResult: string | null;
  /** What marking it complete will do (caseSteps.ts, closingNote). */
  closing: string;
  onComplete: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="breast-complete-title" maxWidth="xs" fullWidth>
      <DialogTitle id="breast-complete-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {caseId ? `Mark case ${caseId} complete?` : "Mark this case complete?"}
      </DialogTitle>
      <DialogContent>
        <Line label="Final diagnosis" text={finalDiagnosis ?? "Not recorded"} />
        {biopsyResult && <Line label="Biopsy result" text={biopsyResult} />}
        <Typography sx={{ mt: 1.5, fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          Check that the final diagnosis still holds. {closing}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <PillButton onClick={onClose}>Not now</PillButton>
        <PillButton variant="filled" onClick={onComplete}>
          Mark case complete
        </PillButton>
      </DialogActions>
    </Dialog>
  );
}
