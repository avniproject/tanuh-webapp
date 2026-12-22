import { Box, Dialog, DialogActions, DialogContent, DialogTitle, Link, Typography } from "@mui/material";
import { useRef } from "react";
import { Link as RouterLink } from "react-router-dom";
import type { Unsent } from "@/auth/unsentWork";
import { PillButton } from "@/breast/ui";
import { CR } from "@/theme/tokens";

export interface SignOutQuestion {
  /** Whose answers they are: a computer may be shared, and somebody else may be the one signing out. */
  name: string;
  left: Unsent[];
  /** Nothing can be saved any more until the page is reloaded and the user signs in again. */
  signInEnded: boolean;
}

/** Asked on Sign out when this browser holds answers of the signed-in user that Avni does not have. */
export function SignOutDialog({ question, onSignOut, onClose }: { question: SignOutQuestion | null; onSignOut: () => void; onClose: () => void }) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(question);
  if (question) last.current = question;
  const asked = last.current;
  // One form can be listed twice: with changes to send, and with answers a colleague's save kept out.
  const forms = new Set(asked?.left.map(({ path, title }) => `${path} ${title}`)).size;
  return (
    <Dialog open={question !== null} onClose={onClose} aria-labelledby="signout-title" maxWidth="sm" fullWidth>
      <DialogTitle id="signout-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {asked && `${asked.name} has ${forms === 1 ? "1 form" : `${forms} forms`} not saved to Avni`}
      </DialogTitle>
      <DialogContent>
        <Typography sx={{ fontFamily: CR.font, fontSize: 14, color: CR.textSecondary }}>
          The answers are only in this browser, and signing out deletes them.{" "}
          {asked?.signInEnded
            ? "The sign-in has ended, so they cannot be saved from here. Reload this page and sign in again: they come back."
            : "To keep them, open each one first:"}
        </Typography>
        <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2.5, fontFamily: CR.font, fontSize: 14, color: CR.text, "& li": { mb: 0.5 } }}>
          {asked?.left.map(({ title, how, path }) => (
            <li key={`${path} ${title} ${how}`}>
              {asked.signInEnded ? (
                title
              ) : (
                <>
                  <Link component={RouterLink} to={path} onClick={onClose} sx={{ color: CR.heading, fontWeight: 600 }}>
                    {title}
                  </Link>{" "}
                  {how}
                </>
              )}
            </li>
          ))}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <PillButton onClick={onSignOut}>Sign out and delete</PillButton>
        {asked?.signInEnded ? (
          <PillButton variant="filled" onClick={() => window.location.reload()}>
            Reload
          </PillButton>
        ) : (
          <PillButton variant="filled" onClick={onClose}>
            Go back
          </PillButton>
        )}
      </DialogActions>
    </Dialog>
  );
}
