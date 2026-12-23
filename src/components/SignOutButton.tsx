import { Button, type SxProps, type Theme } from "@mui/material";
import { useEffect, useState } from "react";
import { uploadsGoing, whenUploadsChange } from "@/api/uploadsGoing";
import { useAuth } from "@/auth/authContext";
import { noSignInLeft } from "@/auth/signInEnded";
import { unsentWork } from "@/auth/unsentWork";
import { flushOpenForms } from "@/breast/autosave";
import { visitsNotBooked } from "@/forms/followUps";
import { SignOutDialog, type SignOutQuestion } from "./SignOutDialog";
import { UploadingDialog } from "./UploadingDialog";

/**
 * Signing out deletes this user's answers that Avni does not have. What can still be saved is saved first, and the user
 * is asked only when something is left, when a submit or the like has not gone in, when a follow-up visit is not booked,
 * or while files still upload.
 */
export function SignOutButton({ sx }: { sx?: SxProps<Theme> }) {
  const { state, signOut } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [question, setQuestion] = useState<SignOutQuestion | null>(null);
  /** How many files are asked about, 0 while the question is not up. It goes once they have ended: the form shows the file then, or why it failed. */
  const [uploading, setUploading] = useState(0);
  useEffect(() => whenUploadsChange(() => setUploading((asked) => asked && uploadsGoing())), []);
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
      const last = await flushOpenForms();
      const left = unsentWork(window.localStorage, window.sessionStorage, user);
      const visits = [...visitsNotBooked.values()];
      if (!last && !left.length && !visits.length) return signOut();
      // While something hangs, so would the question whether the sign-in has ended.
      const signInEnded = left.length > 0 && last !== "going" && (await noSignInLeft(idp));
      setQuestion({ name: user.name || user.username, left, last, visits, signInEnded });
    });
  return (
    <>
      <Button size="small" variant="outlined" onClick={() => (uploadsGoing() ? setUploading(uploadsGoing()) : void ask())} disabled={leaving} sx={sx}>
        {leaving ? "Signing out…" : "Sign out"}
      </Button>
      <UploadingDialog
        files={uploading}
        doing="sign out"
        onStay={() => setUploading(0)}
        onGo={() => {
          setUploading(0);
          void ask();
        }}
      />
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
