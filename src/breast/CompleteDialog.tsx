import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { CR } from "@/theme/tokens";
import { PillButton } from "./ui";

/**
 * Offered after a form is submitted or updated and nothing on the case is left pending. Marking
 * the case complete is still the user's own statement; "Not now" leaves it open.
 */
export function CompleteDialog({
  open,
  caseId,
  onComplete,
  onClose,
}: {
  open: boolean;
  caseId: string | null;
  onComplete: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="breast-complete-title" maxWidth="xs" fullWidth>
      <DialogTitle id="breast-complete-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {caseId ? `Mark case ${caseId} complete?` : "Mark this case complete?"}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          All steps of this case are recorded. Marking it complete moves it to Completed cases; its forms can still be updated.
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
