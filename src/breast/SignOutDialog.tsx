import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useRef } from "react";
import { CR } from "@/theme/tokens";
import { PillButton } from "./ui";

/** Asked on Sign out when this browser holds breast answers of this user that Avni does not have. */
export function SignOutDialog({ count, onSignOut, onClose }: { count: number; onSignOut: () => void; onClose: () => void }) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(count);
  if (count) last.current = count;
  const one = last.current === 1;
  return (
    <Dialog open={count > 0} onClose={onClose} aria-labelledby="breast-signout-title" maxWidth="xs" fullWidth>
      <DialogTitle id="breast-signout-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {one ? "1 form has unsaved changes" : `${last.current} forms have unsaved changes`}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          {one ? "These changes are" : "They are"} only in this browser and not in Avni. Signing out deletes them. To keep them, go back and open the form: one still
          in progress is then saved to Avni, and one already submitted needs Update.
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <PillButton onClick={onSignOut}>Sign out and delete</PillButton>
        <PillButton variant="filled" onClick={onClose}>
          Go back
        </PillButton>
      </DialogActions>
    </Dialog>
  );
}
