import { Box, Stack, Typography } from "@mui/material";
import { useAuth } from "@/auth/authContext";
import { draftMarks } from "@/breast/drafts";
import { SignOutButton } from "@/components/SignOutButton";
import { CR } from "@/theme/tokens";

export function NoProgramme() {
  const { state } = useAuth();
  const user = state.status === "ready" ? state.user : null;
  // Breast forms begun while the account had the programme. They cannot be opened from here, and signing out keeps them.
  const waiting = user ? draftMarks(window.localStorage, { orgId: user.organisationId, userUuid: user.userUUID ?? "" }).size : 0;
  return (
    <Box sx={{ display: "grid", placeItems: "center", py: 8, px: 2 }}>
      <Stack
        spacing={2}
        alignItems="center"
        sx={{
          maxWidth: 520,
          textAlign: "center",
          bgcolor: CR.surface,
          border: `1px solid ${CR.border}`,
          borderRadius: CR.radius.card,
          p: 5,
        }}
      >
        <Typography sx={{ fontFamily: CR.font, fontSize: 22, fontWeight: 600, color: CR.heading }}>
          No programme module allocated yet
        </Typography>
        <Typography sx={{ fontFamily: CR.font, color: CR.textSecondary }}>
          Your account is not in a clinician group for any screening programme. Ask your programme coordinator to add
          you to one, then sign in again.
          {waiting > 0 &&
            ` ${waiting === 1 ? "One breast form you did not finish stays" : `${waiting} breast forms you did not finish stay`} in this browser until then.`}
        </Typography>
        <SignOutButton sx={{ fontFamily: CR.font, borderRadius: CR.radius.pill, borderColor: CR.brand, color: CR.heading, px: 3 }} />
      </Stack>
    </Box>
  );
}
