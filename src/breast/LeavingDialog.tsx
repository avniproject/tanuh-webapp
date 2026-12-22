import { Alert, Box, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { format } from "date-fns";
import { useRef } from "react";
import { CR } from "@/theme/tokens";
import type { Leaving } from "./leaving";
import { PillButton } from "./ui";

/** Who last changed the screening and when, or null when it is as it was first recorded (audit.ts, screeningChange). */
type Change = { who: string | null; when: string } | null;

const asItIsNow = (change: Change): string =>
  change ? `the screening as it is now, last changed${change.who ? ` by ${change.who}` : ""} on ${format(new Date(change.when), "d MMM yyyy, HH:mm")}` : "the screening as it is now";

function List({ answers }: Pick<Leaving, "answers">) {
  return (
    <Box component="ul" sx={{ m: 0, mt: 1, pl: 2.5, fontFamily: CR.font, fontSize: 14, color: CR.text }}>
      {answers.map((a) => (
        <li key={a.label}>
          {a.label}: <b>{a.text}</b>
        </li>
      ))}
    </Box>
  );
}

/** Asked before a submit that would take something off the case which the clinician did not clear on the form (leaving.ts). */
export function LeavingDialog({
  leaving,
  update,
  screeningChange,
  onAnswer,
  onClose,
}: {
  leaving: Leaving | null;
  /** The form was submitted before, so its button says Update. */
  update: boolean;
  screeningChange: Change;
  onAnswer: (answer: "remove" | "keep") => void;
  onClose: () => void;
}) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(leaving);
  if (leaving) last.current = leaving;
  const shown = last.current;
  if (!shown) return null;
  const results = shown.kind === "results";
  return (
    <Dialog open={leaving !== null} onClose={onClose} aria-labelledby="breast-leaving-title" maxWidth="sm" fullWidth>
      <DialogTitle id="breast-leaving-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {results ? `${update ? "Update" : "Submit"} without these results?` : "Keep answers the screening no longer asks for?"}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          {results
            ? "The answers on the form now hide these results, so they would be taken off the case:"
            : `Going by ${asItIsNow(screeningChange)}, these saved answers no longer apply:`}
        </Typography>
        <List answers={shown.answers} />
        <Typography sx={{ mt: 1.5, fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          {results
            ? "If they belong to this case, go back and correct Imaging performed or Biopsy status. They are still there."
            : "Kept, they stay in Avni but do not show on the form. Removed, they are gone even if the screening is put right."}
        </Typography>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", rowGap: 1 }}>
        {/* As in every question here, the filled button on the right is the one that loses nothing. */}
        {!results && <PillButton onClick={onClose}>Go back</PillButton>}
        <PillButton onClick={() => onAnswer("remove")}>{results ? `Remove and ${update ? "update" : "submit"}` : "Remove them"}</PillButton>
        <PillButton variant="filled" onClick={() => (results ? onClose() : onAnswer("keep"))}>
          {results ? "Go back" : "Keep them"}
        </PillButton>
      </DialogActions>
    </Dialog>
  );
}

/** At the top of a form whose saved answers are not all on the screen. */
export function LeavingNote({ leaving, screeningChange }: { leaving: Leaving; screeningChange: Change }) {
  return (
    <Alert severity="warning">
      {leaving.kind === "results"
        ? "This form also holds results that its answers hide now. They stay in Avni until you submit or update this form, which asks about them first:"
        : `Going by ${asItIsNow(screeningChange)}, these saved answers no longer apply. They stay in Avni until you submit or update this form, which asks about them first:`}
      <List answers={leaving.answers} />
    </Alert>
  );
}
