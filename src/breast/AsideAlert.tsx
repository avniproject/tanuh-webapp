import { Alert, Box, Stack, Table, TableBody, TableCell, TableHead, TableRow } from "@mui/material";
import { CR } from "@/theme/tokens";
import type { AsideRow } from "./aside";
import { PillButton } from "./ui";

const cell = { fontFamily: CR.font, fontSize: 14, color: CR.text, verticalAlign: "top", overflowWrap: "anywhere" } as const;

const Row = ({ row: { element, mine, saved } }: { row: AsideRow }) => (
  <TableRow>
    <TableCell sx={{ ...cell, width: "40%" }}>{element.name}</TableCell>
    <TableCell sx={{ ...cell, fontWeight: 600 }}>{mine || "Not answered"}</TableCell>
    <TableCell sx={cell}>{saved || "Not answered"}</TableCell>
  </TableRow>
);

/**
 * Answers of the user's that somebody else's save or discard kept out of Avni, beside what is saved now (aside.ts). What
 * else was on a form that somebody else has begun again comes after them, and does not go back.
 */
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
  /** They are not all the user's: what else was on a discarded form goes back with them, or a colleague's are among them (asideStore.ts). */
  whole: boolean;
  rows: AsideRow[];
  disabled: boolean;
  onPutBack: () => void;
  onDismiss: () => void;
}) {
  const [own, reading] = [rows.filter((row) => !row.reading), rows.filter((row) => row.reading)];
  const allMine = own.length > 0 && !whole;
  return (
    <Alert severity="warning" sx={{ mb: 2, "& .MuiAlert-message": { flexGrow: 1, minWidth: 0 } }} data-testid="breast-aside">
      {note}
      {/* A whole assessment can be in it, so it scrolls inside itself. */}
      <Box
        role="region"
        aria-label={allMine ? `Your answers to ${title}` : `What was on ${title}`}
        tabIndex={0}
        sx={{ mt: 1.5, maxHeight: 320, overflow: "auto", bgcolor: CR.surface, border: `1px solid ${CR.border}`, borderRadius: CR.radius.panel }}
      >
        <Table size="small" stickyHeader>
          <TableHead>
            <TableRow>
              {["Question", allMine ? "Your answer" : "On that form", "Saved now"].map((head) => (
                <TableCell key={head} sx={{ ...cell, fontWeight: 600, bgcolor: CR.surface }}>
                  {head}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {own.map((row) => (
              <Row key={row.element.uuid} row={row} />
            ))}
            {own.length > 0 && reading.length > 0 && (
              <TableRow>
                <TableCell colSpan={3} sx={{ ...cell, fontWeight: 600, bgcolor: CR.tableHead }}>
                  Also on the old form, whoever entered it (for reading only)
                </TableCell>
              </TableRow>
            )}
            {reading.map((row) => (
              <Row key={row.element.uuid} row={row} />
            ))}
          </TableBody>
        </Table>
      </Box>
      <Stack direction="row" sx={{ mt: 1.5, flexWrap: "wrap", gap: 1 }}>
        {own.length > 0 && (
          <PillButton variant="filled" disabled={disabled} onClick={onPutBack}>
            {whole ? "Put them back in the form" : "Put mine back in the form"}
          </PillButton>
        )}
        <PillButton disabled={disabled} onClick={onDismiss}>
          {whole ? "Leave them out" : own.length ? "Keep what is saved" : "Close this list"}
        </PillButton>
      </Stack>
    </Alert>
  );
}
