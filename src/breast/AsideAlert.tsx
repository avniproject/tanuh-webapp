import { Alert, Box, Stack, Table, TableBody, TableCell, TableHead, TableRow } from "@mui/material";
import { CR } from "@/theme/tokens";
import type { AsideRow } from "./aside";
import { PillButton } from "./ui";

const cell = { fontFamily: CR.font, fontSize: 14, color: CR.text, verticalAlign: "top", overflowWrap: "anywhere" } as const;

/** Answers of the user's that somebody else's save or discard kept out of Avni, beside what is saved now (aside.ts). */
export function AsideAlert({
  title,
  note,
  whole,
  rows,
  disabled,
  onPutBack,
  onDismiss,
}: {
  /** The form they belong to. */
  title: string;
  note: string;
  /** What else was on a discarded form is among them, so they are not all the user's (asideStore.ts, Aside.rest). */
  whole: boolean;
  rows: AsideRow[];
  disabled: boolean;
  onPutBack: () => void;
  onDismiss: () => void;
}) {
  return (
    <Alert severity="warning" sx={{ mb: 2, "& .MuiAlert-message": { flexGrow: 1, minWidth: 0 } }} data-testid="breast-aside">
      {note}
      {/* A whole assessment can be in it, so it scrolls inside itself. */}
      <Box
        role="region"
        aria-label={whole ? `What was on ${title}` : `Your answers to ${title}`}
        tabIndex={0}
        sx={{ mt: 1.5, maxHeight: 320, overflow: "auto", bgcolor: CR.surface, border: `1px solid ${CR.border}`, borderRadius: CR.radius.panel }}
      >
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              {["Question", whole ? "On that form" : "Your answer", "Saved now"].map((head) => (
                <TableCell key={head} sx={{ ...cell, fontWeight: 600, bgcolor: CR.surface }}>
                  {head}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map(({ element, mine, saved }) => (
              <TableRow key={element.uuid}>
                <TableCell sx={{ ...cell, width: "40%" }}>{element.name}</TableCell>
                <TableCell sx={{ ...cell, fontWeight: 600 }}>{mine || "Not answered"}</TableCell>
                <TableCell sx={cell}>{saved || "Not answered"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
      <Stack direction="row" sx={{ mt: 1.5, flexWrap: "wrap", gap: 1 }}>
        <PillButton variant="filled" disabled={disabled} onClick={onPutBack}>
          {whole ? "Put them back in the form" : "Put mine back in the form"}
        </PillButton>
        <PillButton disabled={disabled} onClick={onDismiss}>
          {whole ? "Leave them out" : "Keep what is saved"}
        </PillButton>
      </Stack>
    </Alert>
  );
}
