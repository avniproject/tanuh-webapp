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
  /** What was last asked for in a case, a submit say, is still on its way or did not go in. */
  last: "going" | "failed" | null;
  /** Of reviews that are saved, what to do about the visits that are not booked (followUps.ts). */
  visits: string[];
  /** Nothing can be saved any more until the page is reloaded and the user signs in again. */
  signInEnded: boolean;
}

const LAST = {
  going: { title: "Your last change is still being saved", text: "Give it a moment, then sign out again. Signing out now may stop it." },
  failed: { title: "Your last change may not be saved", text: "Go back and check the case, or sign out without it." },
};
const NOT_BOOKED = { title: "A follow-up visit is not booked", text: null };
const words = { fontFamily: CR.font, fontSize: 14, color: CR.textSecondary };

/** Asked on Sign out when this browser holds answers of the signed-in user that Avni does not have, or their last change has not gone in. */
export function SignOutDialog({ question, onSignOut, onClose }: { question: SignOutQuestion | null; onSignOut: () => void; onClose: () => void }) {
  // The words stay as they were while the dialog fades out.
  const last = useRef(question);
  if (question) last.current = question;
  const asked = last.current;
  // One form can be listed twice: with changes to send, and with answers a colleague's save kept out.
  const forms = new Set(asked?.left.map(({ path, title }) => `${path} ${title}`)).size;
  const going = asked?.last === "going";
  // A booking that failed is the last change too, and is said in full.
  const change = !going && asked?.visits.length ? NOT_BOOKED : asked?.last ? LAST[asked.last] : null;
  return (
    <Dialog open={question !== null} onClose={onClose} aria-labelledby="signout-title" maxWidth="sm" fullWidth>
      <DialogTitle id="signout-title" sx={{ fontFamily: CR.font, fontWeight: 600 }}>
        {change ? change.title : asked && `${asked.name} has ${forms === 1 ? "1 form" : `${forms} forms`} not saved to Avni`}
      </DialogTitle>
      <DialogContent>
        {change?.text && <Typography sx={words}>{change.text}</Typography>}
        {asked?.visits.map((text) => (
          <Typography key={text} sx={{ ...words, mt: going ? 1 : 0, mb: 1 }}>
            {text}
          </Typography>
        ))}
        {forms > 0 && (
          <>
            <Typography sx={{ ...words, mt: change ? 1 : 0 }}>
              {going ? "These answers are only in this browser, and signing out deletes them:" : "The answers are only in this browser, and signing out deletes them. "}
              {asked?.signInEnded
                ? "The sign-in has ended, so they cannot be saved from here. Reload this page and sign in again: they come back."
                : !going && "To keep them, open each one first:"}
            </Typography>
            <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2.5, fontFamily: CR.font, fontSize: 14, color: CR.text, "& li": { mb: 0.5 } }}>
              {asked?.left.map(({ title, how, path }) => (
                <li key={`${path} ${title} ${how}`}>
                  {asked.signInEnded || going ? (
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
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <PillButton onClick={onSignOut}>{forms ? "Sign out and delete" : "Sign out anyway"}</PillButton>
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
