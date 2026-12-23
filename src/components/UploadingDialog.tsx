import { Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { useRef } from "react";
import { uploadsQuestion } from "@/api/uploadsGoing";
import { PillButton } from "@/breast/ui";
import { CR } from "@/theme/tokens";

/** Asked before a case is left, or the user signs out, while files upload. `files`: how many, 0 while there is nothing to ask. */
export function UploadingDialog({
  files,
  doing,
  update,
  onStay,
  onGo,
}: {
  files: number;
  doing: "leave" | "sign out";
  /** The files go on a form that was submitted before. */
  update?: boolean;
  onStay: () => void;
  onGo: () => void;
}) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(files);
  if (files) last.current = files;
  const { title, text, go } = uploadsQuestion(last.current, doing, update);
  return (
    <Dialog open={files > 0} onClose={onStay} aria-labelledby="uploading-title" maxWidth="xs" fullWidth>
      <DialogTitle id="uploading-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {title}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>{text}</Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", rowGap: 1 }}>
        <PillButton onClick={onGo}>{go}</PillButton>
        <PillButton variant="filled" onClick={onStay}>
          Stay
        </PillButton>
      </DialogActions>
    </Dialog>
  );
}
