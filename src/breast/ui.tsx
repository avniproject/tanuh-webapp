import { Box, Button, Paper, type SxProps, type Theme } from "@mui/material";
import type { ReactNode } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import { CR, TONES, type Tone } from "@/theme/tokens";
import { HIGH_RISK } from "./breastConcepts";
import type { FormStatus } from "./breastList";

// The breast screens' small parts, drawn with the oral review screens' own: StatusBadge for a
// status, MUI's Button and outlined Paper for the rest (PE-316).

/** A plain label, such as where she was referred. A status is a RiskPill or a FormStatusPill. */
export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <Box
      component="span"
      sx={{
        display: "inline-block",
        px: 1,
        py: 0.25,
        borderRadius: CR.radius.pill,
        bgcolor: TONES[tone].bg,
        color: TONES[tone].fg,
        fontSize: "0.8rem",
        fontWeight: 600,
        lineHeight: 1.6,
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </Box>
  );
}

/** The risk class the screening form's model worked out, marked as a model's result. */
export function RiskPill({ risk }: { risk: string | null }) {
  if (!risk) {
    return (
      <StatusBadge
        tone="neutral"
        label="No result"
        tooltip="The risk model gave no result: some of the answers it needs were not recorded."
        testId="breast-risk"
        state="none"
      />
    );
  }
  const high = risk === HIGH_RISK;
  return (
    <StatusBadge
      tone={high ? "concern" : "good"}
      label={high ? "High risk" : "Low risk"}
      tooltip="Worked out by the risk model from the answers recorded at screening."
      ai
      testId="breast-risk"
      state={high ? "high" : "low"}
    />
  );
}

const STATUS: Record<FormStatus, { label: string; tone: "neutral" | "caution" | "good"; tooltip: string }> = {
  not_started: { label: "Not started", tone: "neutral", tooltip: "This form has not been started." },
  draft: { label: "Draft", tone: "caution", tooltip: "Started in this browser and not yet submitted." },
  submitted: { label: "Submitted", tone: "good", tooltip: "This form has been submitted." },
};

export function FormStatusPill({ status }: { status: FormStatus }) {
  const s = STATUS[status];
  return <StatusBadge tone={s.tone} label={s.label} tooltip={s.tooltip} testId="breast-form-status" state={status} />;
}

export function Card({ children, sx }: { children: ReactNode; sx?: SxProps<Theme> }) {
  return (
    <Paper variant="outlined" sx={[{ overflow: "hidden" }, ...(Array.isArray(sx) ? sx : [sx])]}>
      {children}
    </Paper>
  );
}

export function PillButton({
  children,
  onClick,
  variant = "outlined",
  disabled,
  type,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "outlined" | "filled";
  disabled?: boolean;
  type?: "button" | "submit";
}) {
  return (
    <Button
      type={type ?? "button"}
      onClick={onClick}
      disabled={disabled}
      variant={variant === "filled" ? "contained" : "outlined"}
      disableElevation
      sx={{ whiteSpace: "nowrap" }}
    >
      {children}
    </Button>
  );
}
