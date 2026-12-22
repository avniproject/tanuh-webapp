import { Button, type SxProps, type Theme } from "@mui/material";
import { useState } from "react";
import { useAuth } from "@/auth/authContext";
import { noSignInLeft } from "@/auth/signInEnded";
import { unsentWork } from "@/auth/unsentWork";
import { flushOpenForms } from "@/breast/autosave";
import { SignOutDialog, type SignOutQuestion } from "./SignOutDialog";

/**
 * Signing out deletes this user's answers that Avni does not have. What can still be saved is saved first, and the user
 * is asked only when something is left.
 */
export function SignOutButton({ sx }: { sx?: SxProps<Theme> }) {
  const { state, signOut } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [question, setQuestion] = useState<SignOutQuestion | null>(null);
  if (state.status !== "ready") return null;
  const { user, idp } = state;
  const during = async (work: () => Promise<void>) => {
    setLeaving(true);
    try {
      await work();
    } finally {
      setLeaving(false);
    }
  };
  const ask = () =>
    during(async () => {
      await flushOpenForms();
      const left = unsentWork(window.localStorage, window.sessionStorage, user);
      if (left.length) setQuestion({ name: user.name || user.username, left, signInEnded: await noSignInLeft(idp) });
      else await signOut();
    });
  return (
    <>
      <Button size="small" variant="outlined" onClick={() => void ask()} disabled={leaving} sx={sx}>
        {leaving ? "Signing out…" : "Sign out"}
      </Button>
      <SignOutDialog
        question={question}
        onClose={() => setQuestion(null)}
        onSignOut={() => {
          setQuestion(null);
          void during(signOut);
        }}
      />
    </>
  );
}
