import { AppBar, Avatar, Box, Button, Stack, Toolbar, Typography } from "@mui/material";
import { useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import tanuhLogo from "@/assets/logo.png";
import { useAuth } from "@/auth/authContext";
import { BREAST_HOME, PROGRAMMES, allocatedProgrammes, oralListPath, programmeOfPath, showsSections } from "@/auth/programmes";
import { flushOpenForms } from "@/breast/autosave";
import { draftMarks, type DraftScope } from "@/breast/drafts";
import { SignOutDialog } from "@/breast/SignOutDialog";
import { useOpenCaseCount } from "@/breast/useOpenCaseCount";
import { isProgrammeManager } from "@/auth/roles";
import { CR } from "@/theme/tokens";

export function AppShell() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { state, signOut } = useAuth();
  // The two lists use more of a wide screen; a case page keeps its narrower width.
  const isList = pathname.startsWith(oralListPath("pending")) || pathname.startsWith(oralListPath("completed"));
  const username = state.status === "ready" ? state.user.name || state.user.username : "";
  // The Data Quality screens are wider than the review screens, and a user who may open both
  // gets a link to each in the header.
  const dataQuality = pathname.startsWith("/data-quality");
  const programmes = state.status === "ready" ? allocatedProgrammes(state.user) : [];
  const programmeManager = state.status === "ready" && isProgrammeManager(state.user);
  const active = programmeOfPath(pathname);
  const breastList = pathname === BREAST_HOME;
  const user = state.status === "ready" ? state.user : null;
  const scope: DraftScope = { orgId: user?.organisationId, userUuid: user?.userUUID ?? "" };
  const openBreastCases = useOpenCaseCount(programmes.includes("breast"), scope, pathname);
  // Signing out deletes this user's breast answers that Avni does not have. The open case is saved first, and she is
  // asked only when something is still left.
  const [leaving, setLeaving] = useState(false);
  const [unsaved, setUnsaved] = useState(0);
  const askSignOut = async () => {
    setLeaving(true);
    try {
      await flushOpenForms();
      const left = draftMarks(window.localStorage, scope).size;
      if (left) setUnsaved(left);
      else await signOut();
    } finally {
      setLeaving(false);
    }
  };
  // Each module opens directly; someone with more than one section gets a switch in the header.
  const sections = [
    ...programmes.map((key) => ({
      label: PROGRAMMES[key].name,
      to: PROGRAMMES[key].home,
      on: active === key,
      // The breast module shows how many cases are open in the user's hospitals.
      count: key === "breast" ? openBreastCases : null,
    })),
    ...(programmeManager ? [{ label: "Data Quality", to: "/data-quality", on: dataQuality, count: null }] : []),
  ];
  const title = dataQuality ? "Data Quality" : "Clinician Review";

  return (
    <Box
      sx={{
        minHeight: "100vh",
        bgcolor: "background.default",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <AppBar
        position="sticky"
        color="default"
        elevation={0}
        sx={{
          background: `linear-gradient(90deg, ${CR.headerFrom}, ${CR.headerTo})`,
          color: "#fff",
          fontFamily: CR.shellFont,
        }}
      >
        <Toolbar sx={{ minHeight: { xs: 56, sm: 72 }, gap: 1, px: { xs: 1.5, sm: 3 } }}>
          <Stack
            direction="row"
            alignItems="center"
            spacing={{ xs: 1, sm: 2 }}
            sx={{ cursor: "pointer", minWidth: 0 }}
            onClick={() => navigate("/")}
          >
            <Box
              component="img"
              src={tanuhLogo}
              alt="Tanuh"
              sx={{
                height: { xs: 40, sm: 48 },
                width: "auto",
                flexShrink: 0,
                bgcolor: "#fff",
                borderRadius: "10px",
                p: 0.25,
              }}
            />
            <Typography
              variant="h5"
              sx={{
                fontFamily: CR.shellFont,
                color: "#fff",
                fontWeight: 500,
                fontSize: { xs: "1rem", sm: "1.5rem" },
                display: { xs: "none", sm: "block" },
              }}
            >
              {title}
            </Typography>
          </Stack>
          {showsSections(sections) && (
            <Stack direction="row" spacing={1} sx={{ ml: { xs: 1, sm: 3 }, flexWrap: "wrap" }}>
              {sections.map((section) => (
                <Button
                  key={section.to}
                  size="small"
                  variant={section.on ? "outlined" : "text"}
                  aria-current={section.on ? "page" : undefined}
                  onClick={() => navigate(section.to)}
                  sx={{
                    fontFamily: CR.shellFont,
                    color: "#fff",
                    borderColor: "rgba(255,255,255,.6)",
                    borderRadius: CR.radius.pill,
                    "&:hover": { borderColor: "#fff", bgcolor: "rgba(255,255,255,.08)" },
                  }}
                >
                  {section.label}
                  {section.count !== null && (
                    <Box
                      component="span"
                      aria-label={`${section.count} open ${section.count === 1 ? "case" : "cases"}`}
                      data-testid="breast-open-count"
                      sx={{
                        ml: 1,
                        minWidth: 22,
                        px: 0.75,
                        borderRadius: CR.radius.pill,
                        bgcolor: "rgba(255,255,255,.22)",
                        fontSize: 12,
                        fontWeight: 700,
                        lineHeight: "20px",
                        textAlign: "center",
                      }}
                    >
                      {section.count}
                    </Box>
                  )}
                </Button>
              ))}
            </Stack>
          )}
          <Box sx={{ flexGrow: 1 }} />
          {username && (
            <Stack direction="row" alignItems="center" spacing={{ xs: 0.5, sm: 1.5 }}>
              <Avatar sx={{ width: 36, height: 36, fontSize: 15, bgcolor: CR.avatar, color: CR.avatarText, fontWeight: 600 }}>{username.charAt(0).toUpperCase()}</Avatar>
              <Typography variant="body2" sx={{ display: { xs: "none", sm: "block" }, fontFamily: CR.shellFont, fontWeight: 600 }}>
                {username}
              </Typography>
              <Button
                size="small"
                variant="outlined"
                onClick={() => void askSignOut()}
                disabled={leaving}
                sx={{
                  fontFamily: CR.shellFont,
                  color: "#fff",
                  borderColor: "rgba(255,255,255,.6)",
                  borderRadius: CR.radius.pill,
                  px: 2,
                  "&:hover": { borderColor: "#fff", bgcolor: "rgba(255,255,255,.08)" },
                  "&.Mui-disabled": { color: "rgba(255,255,255,.7)", borderColor: "rgba(255,255,255,.4)" },
                }}
              >
                {leaving ? "Signing out…" : "Sign out"}
              </Button>
              <SignOutDialog count={unsaved} onClose={() => setUnsaved(0)} onSignOut={() => void signOut()} />
            </Stack>
          )}
        </Toolbar>
      </AppBar>
      <Box
        component="main"
        sx={{
          p: { xs: 1.5, sm: 3 },
          maxWidth: dataQuality || isList || breastList ? 1600 : 1200,
          mx: "auto",
          width: "100%",
          flexGrow: 1,
          boxSizing: "border-box",
        }}
      >
        <Outlet />
      </Box>
    </Box>
  );
}
