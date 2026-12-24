import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import { Box, ButtonBase, Collapse, Table, TableBody, TableCell, TableHead, TableRow, Typography } from "@mui/material";
import { format } from "date-fns";
import { useId, useState } from "react";
import { CR } from "@/theme/tokens";
import type { AuditEntry } from "./audit";
import { Card } from "./ui";

const when = (iso: string | null): string => (iso ? format(new Date(iso), "d MMM yyyy, HH:mm") : "—");

/** Who saved each part of the case and when. Closed until asked for, at the foot of every step. */
export function AuditLog({ entries }: { entries: AuditEntry[] }) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <Card sx={{ mt: 2.5 }}>
      <ButtonBase
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((o) => !o)}
        sx={{
          width: "100%",
          justifyContent: "space-between",
          px: { xs: 2, sm: 3 },
          py: 1.75,
          "&:hover": { bgcolor: CR.hover },
          "&:focus-visible": { outline: `2px solid ${CR.brand}`, outlineOffset: -2 },
        }}
      >
        {/* A span: a button may not hold a heading. */}
        <Typography component="span" sx={{ fontFamily: CR.font, fontSize: 15, fontWeight: 600, color: CR.heading }}>
          Audit log
        </Typography>
        <ExpandMoreIcon sx={{ color: CR.textSecondary, transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms" }} />
      </ButtonBase>
      <Collapse in={open} unmountOnExit>
        <Box id={panel} sx={{ px: { xs: 2, sm: 3 }, pb: 2 }}>
          <Typography sx={{ mb: 1, fontFamily: CR.font, fontSize: 13, color: CR.textSecondary }}>
            Avni records who created each visit and who last changed it, not every change in between.
          </Typography>
          <Box sx={{ overflowX: "auto" }}>
            <Table size="small" data-testid="breast-audit-log">
              <TableHead>
                <TableRow>
                  <TableCell>Step</TableCell>
                  <TableCell>What happened</TableCell>
                  <TableCell>By</TableCell>
                  <TableCell>When</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {entries.map((e) => (
                  <TableRow key={`${e.step}-${e.event}`}>
                    <TableCell>{e.step}</TableCell>
                    <TableCell>{e.event}</TableCell>
                    <TableCell>{e.who ?? "—"}</TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{when(e.when)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Box>
        </Box>
      </Collapse>
    </Card>
  );
}
