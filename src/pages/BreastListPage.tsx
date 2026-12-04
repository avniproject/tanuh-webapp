import {
  Alert,
  Box,
  Button,
  InputAdornment,
  MenuItem,
  Paper,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  TextField,
  ButtonBase,
  Tab,
  Tabs,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { useTheme } from "@mui/material/styles";
import SearchIcon from "@mui/icons-material/Search";
import { format } from "date-fns";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/auth/authContext";
import { breastSubjectPath } from "@/auth/programmes";
import { TILES, filterCases, inTab, tileCount, type BreastCase, type CaseTab, type CaseTile } from "@/breast/breastList";
import { loadBreastCases } from "@/breast/loadBreastCases";
import { ClinicianStatusPill, FormStatusPill, ImagingStatusPill, RiskPill } from "@/breast/ui";
import { useAsync } from "@/hooks/useAsync";

// Laid out as the oral review lists are (components/EncounterList.tsx): the same table, paging,
// filters, loading rows and phone cards (PE-316).

const PAGE_SIZE = 50;

function referral(c: BreastCase): string {
  return c.hospital ? `${c.hospital} · ${c.reason}` : c.reason;
}

/** What the case waits for next, or that it is ready to be marked complete. */
function nextText(c: BreastCase): string {
  if (c.completed) return "Completed";
  return c.nextPending ? c.nextPending.label : "Nothing pending · ready to mark complete";
}

const screened = (c: BreastCase) => format(new Date(c.screenedOn), "dd MMM yyyy");

export function BreastListPage() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [tab, setTab] = useState<CaseTab>("open");
  // At most one tile filters the list; null is the tab's own "all" tile.
  const [tile, setTile] = useState<CaseTile | null>(null);
  const [search, setSearch] = useState("");
  const [hospital, setHospital] = useState("");
  const [page, setPage] = useState(0);
  const user = state.status === "ready" ? state.user : null;
  const { data, error, loading } = useAsync(
    () => loadBreastCases({ orgId: user?.organisationId, userUuid: user?.userUUID ?? "" }),
    [user?.userUUID],
  );
  const hospitals = useMemo(
    () => [...new Set((data ?? []).map((c) => c.hospital).filter((h): h is string => !!h))].sort(),
    [data],
  );
  // Tiles count the tab's cases at the chosen hospital, whatever tile is on.
  const inView = useMemo(
    () => inTab(data ?? [], tab).filter((c) => !hospital || c.hospital === hospital),
    [data, tab, hospital],
  );
  const rows = useMemo(() => filterCases(inView, tile, search), [inView, tile, search]);
  // A narrower list starts again from its first page.
  useEffect(() => setPage(0), [tab, tile, search, hospital]);
  const tiles: Array<{ key: CaseTile | null; label: string; count: number }> = [
    { key: null, label: tab === "open" ? "All open cases" : "Completed cases", count: inView.length },
    ...TILES[tab].map((t) => ({ ...t, count: tileCount(inView, t.key) })),
  ];
  const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const open = (c: BreastCase) => navigate(breastSubjectPath(c.screeningUuid));

  return (
    <Box>
      <Box sx={{ mb: 2 }}>
        <Typography variant="h5" component="h1">
          Breast Cancer Screening
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Women referred by FLWs for hospital assessment
        </Typography>
      </Box>

      <Tabs
        value={tab}
        onChange={(_, next: CaseTab) => {
          setTab(next);
          setTile(null);
        }}
        aria-label="Open or completed cases"
        sx={{ mb: 2 }}
      >
        <Tab value="open" label="Open cases" sx={{ textTransform: "none" }} />
        <Tab value="completed" label="Completed cases" sx={{ textTransform: "none" }} />
      </Tabs>

      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction="row" sx={{ flexWrap: "wrap", gap: 1 }}>
          {tiles.map((t) => {
            const on = tile === t.key;
            return (
              <ButtonBase
                key={t.key ?? "all"}
                aria-pressed={on}
                onClick={() => setTile(t.key)}
                data-testid={`breast-tile-${t.key ?? "all"}`}
                sx={{
                  flex: "1 1 120px",
                  display: "block",
                  textAlign: "left",
                  p: 1.5,
                  borderRadius: 1.5,
                  border: 1.5,
                  borderColor: on ? "primary.main" : "divider",
                  bgcolor: on ? "action.selected" : "background.paper",
                  "&:focus-visible": { outline: 2, outlineColor: "primary.main", outlineOffset: 2 },
                }}
              >
                <Typography variant="body2" color="text.secondary">
                  {t.label}
                </Typography>
                <Typography
                  variant="h5"
                  component="div"
                  sx={{ mt: 0.5, color: t.key === "high" ? "error.dark" : "text.primary" }}
                >
                  {data ? t.count : "–"}
                </Typography>
              </ButtonBase>
            );
          })}
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2 }}>
          Select a tile to filter the list.
        </Typography>
        <Stack direction={{ xs: "column", md: "row" }} spacing={2} alignItems={{ md: "center" }}>
          {hospitals.length === 1 && (
            <Box>
              <Typography variant="caption" color="text.secondary" component="div">
                Hospital
              </Typography>
              <Typography sx={{ fontWeight: 600 }}>
                {hospitals[0]}
                <Typography component="span" variant="body2" color="text.secondary">
                  {" "}
                  · your facility
                </Typography>
              </Typography>
            </Box>
          )}
          {hospitals.length > 1 && (
            <TextField
              select
              size="small"
              label="Hospital"
              value={hospital}
              onChange={(e) => setHospital(e.target.value)}
              // With no hospital chosen the box reads "All hospitals", not an empty label.
              SelectProps={{ displayEmpty: true }}
              InputLabelProps={{ shrink: true }}
              sx={{ minWidth: 240, maxWidth: 360 }}
            >
              <MenuItem value="">All hospitals</MenuItem>
              {hospitals.map((h) => (
                <MenuItem key={h} value={h}>
                  {h}
                </MenuItem>
              ))}
            </TextField>
          )}
          <TextField
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Subject ID"
            inputProps={{ "aria-label": "Search by Subject ID" }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
            sx={{ width: { xs: "100%", md: 320 } }}
          />
        </Stack>
      </Paper>

      <Paper variant="outlined">
        {loading && (
          <Stack spacing={1} sx={{ p: 2 }}>
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} variant="rounded" height={isMobile ? 96 : 48} />
            ))}
          </Stack>
        )}
        {error && (
          <Alert severity="error" sx={{ m: 2 }}>
            The list could not be loaded: {error}. Reload to try again.
          </Alert>
        )}
        {data && rows.length === 0 && (
          <Typography color="text.secondary" sx={{ p: 5, textAlign: "center" }}>
            {data.length === 0
              ? "No woman has been referred to a hospital in your area yet."
              : inView.length === 0 && tab === "completed"
                ? "No case has been marked complete yet."
                : "No case matches this filter."}
          </Typography>
        )}
        {data && rows.length > 0 && isMobile && (
          <Stack spacing={1} sx={{ p: 1.5 }}>
            {shown.map((c) => (
              <Paper
                key={c.screeningUuid}
                variant="outlined"
                onClick={() => open(c)}
                sx={{ p: 1.5, cursor: "pointer" }}
              >
                <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={1}>
                  <Typography sx={{ fontWeight: 700 }}>{c.subjectId}</Typography>
                  <RiskPill risk={c.risk} />
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                  {screened(c)}
                  {c.age != null ? ` · ${c.age} years` : ""}
                </Typography>
                <Typography variant="body2" sx={{ mt: 0.5 }}>
                  {referral(c)}
                </Typography>
                <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: "wrap", rowGap: 0.5 }}>
                  <FormStatusPill status={c.assessment} />
                  <ImagingStatusPill status={c.imaging} />
                  <ClinicianStatusPill status={c.clinician} waitsForImaging={c.clinicianWaitsForImaging} />
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
                  {nextText(c)}
                </Typography>
              </Paper>
            ))}
          </Stack>
        )}
        {data && rows.length > 0 && !isMobile && (
          <TableContainer>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>S.No</TableCell>
                  <TableCell>Subject ID</TableCell>
                  <TableCell>Screened on</TableCell>
                  <TableCell>Age</TableCell>
                  <TableCell>AI risk</TableCell>
                  <TableCell>Referral</TableCell>
                  <TableCell>Assessment</TableCell>
                  <TableCell>Imaging &amp; reports</TableCell>
                  <TableCell>Clinician assessment</TableCell>
                  <TableCell>Next pending</TableCell>
                  <TableCell />
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((c, i) => (
                  <TableRow key={c.screeningUuid} hover onClick={() => open(c)} sx={{ cursor: "pointer" }}>
                    <TableCell>{page * PAGE_SIZE + i + 1}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>{c.subjectId}</TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{screened(c)}</TableCell>
                    <TableCell>{c.age ?? "—"}</TableCell>
                    <TableCell>
                      <RiskPill risk={c.risk} />
                    </TableCell>
                    <TableCell>{referral(c)}</TableCell>
                    <TableCell>
                      <FormStatusPill status={c.assessment} />
                    </TableCell>
                    <TableCell>
                      <ImagingStatusPill status={c.imaging} />
                    </TableCell>
                    <TableCell>
                      <ClinicianStatusPill status={c.clinician} waitsForImaging={c.clinicianWaitsForImaging} />
                    </TableCell>
                    <TableCell>{nextText(c)}</TableCell>
                    <TableCell align="right">
                      <Button size="small" variant="outlined" onClick={() => open(c)}>
                        {c.completed ? "View" : "Review"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        {data && rows.length > PAGE_SIZE && (
          <TablePagination
            component="div"
            count={rows.length}
            page={page}
            onPageChange={(_, next) => setPage(next)}
            rowsPerPage={PAGE_SIZE}
            rowsPerPageOptions={[PAGE_SIZE]}
          />
        )}
      </Paper>
    </Box>
  );
}
