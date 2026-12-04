import { Button } from "@mui/material";

/** The arrow at the head of a case page that returns to the list it was opened from. */
export function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <Button
      onClick={onBack}
      size="large"
      sx={{
        minWidth: 0,
        px: { xs: 1, sm: 1.5 },
        fontSize: { xs: 24, sm: 28 },
        lineHeight: 1,
        flexShrink: 0,
      }}
      aria-label="Back"
    >
      ←
    </Button>
  );
}
