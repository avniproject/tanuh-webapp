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
  IconButton,
  Tab,
  Tabs,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { NO_TOKEN, SIGN_IN_ENDED } from "@/auth/signInEnded";
import { useTheme } from "@mui/material/styles";
import ClearIcon from "@mui/icons-material/Clear";
import SearchIcon from "@mui/icons-material/Search";
import { format } from "date-fns";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { breastListKey } from "@/api/listState";
import { useAuth } from "@/auth/authContext";
import { breastSubjectPath } from "@/auth/programmes";
import type { ClinicianFormKey } from "@/breast/breastConcepts";
import {
  ALL_TILE,
  TAB_LABEL,
  TILES,
  atHospital,
  earlierLine,
  emptyList,
  filterCases,
  hospitalsIn,
  inTab,
  keptHospital,
  nextText,
  tileCount,
  type BreastCase,
  type CaseTab,
  type CaseTile,
  type ListView,
} from "@/breast/breastList";
import { loadBreastCases, watchBreastCases } from "@/breast/loadBreastCases";
import { ClinicianStatusPill, FormStatusPill, ImagingStatusPills, RiskPill, UnsentPill } from "@/breast/ui";
import { useAsync } from "@/hooks/useAsync";

// Laid out as the oral review lists are (components/EncounterList.tsx): the same table, paging,
// filters, loading rows and phone cards (PE-316).

const PAGE_SIZE = 50;

function referral(c: BreastCase): string {
  return c.hospital ? `${c.hospital} · ${c.reason}` : c.reason;
}

type KeptView = ListView & { page: number };

function readListState(key: string): KeptView {
  const fresh: KeptView = { tab: "open", tile: null, search: "", hospital: "", page: 0 };
  try {
    const raw = window.sessionStorage.getItem(key);
    const stored = raw ? (JSON.parse(raw) as Partial<KeptView>) : {};
    const tab: CaseTab = stored.tab === "completed" ? "completed" : "open";
    return {
      tab,
      tile: TILES[tab].some((t) => t.key === stored.tile) ? (stored.tile as CaseTile) : null,
      search: typeof stored.search === "string" ? stored.search : "",
      hospital: typeof stored.hospital === "string" ? stored.hospital : "",
      page: Number.isInteger(stored.page) && stored.page! > 0 ? stored.page! : 0,
    };
  } catch {
    return fresh;
  }
}

const screened = (c: BreastCase) => format(new Date(c.screenedOn), "dd MMM yyyy");

/** Her earlier cases that still need somebody, which can be why a row is under a tile; each opens from this one's page. */
function EarlierCases({ of }: { of: BreastCase }) {
  return of.earlier.map((e) => (
    <Typography key={e.screeningUuid} variant="caption" color="text.secondary" component="div">
      {earlierLine(e, of.hospital)}
    </Typography>
  ));
}

/** One form's cell in the table: its status, and under it that changes to it were not submitted. */
function FormCell({ of, form, children }: { of: BreastCase; form: ClinicianFormKey; children: ReactNode }) {
  return (
    <Stack spacing={0.5} alignItems="flex-start">
      {children}
      {of.unsent.includes(form) && <UnsentPill forms={[form]} />}
    </Stack>
  );
}

export function BreastListPage() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const user = state.status === "ready" ? state.user : null;
  // The tab, tile, search, hospital and page are kept for the session, so they are still there when
  // the user comes back from a case.
  const storeKey = breastListKey(user?.organisationId, user?.userUUID);
  const kept = useMemo(() => readListState(storeKey), [storeKey]);
  const [tab, setTab] = useState<CaseTab>(kept.tab);
  // At most one tile filters the list; null is the tab's own "all" tile.
  const [tile, setTile] = useState<CaseTile | null>(kept.tile);
  const [search, setSearch] = useState(kept.search);
  const [hospital, setHospital] = useState(kept.hospital);
  const [chosenPage, setPage] = useState(kept.page);
  // A narrower list starts again from its first page.
  const narrowed = JSON.stringify([tab, tile, search, hospital]);
  const [pageOf, setPageOf] = useState(narrowed);
  if (pageOf !== narrowed) {
    setPageOf(narrowed);
    setPage(0);
  }
  useEffect(() => {
    try {
      window.sessionStorage.setItem(storeKey, JSON.stringify({ tab, tile, search, hospital, page: chosenPage }));
    } catch {
      // Storage full or switched off: the list still works, it just starts afresh next time.
    }
  }, [storeKey, tab, tile, search, hospital, chosenPage]);
  const { data, error, loading } = useAsync(
    () => loadBreastCases({ orgId: user?.organisationId, userUuid: user?.userUUID ?? "" }),
    [user?.userUUID],
    watchBreastCases,
  );
  const hospitals = useMemo(() => hospitalsIn(data ?? []), [data]);
  // A hospital remembered from before that is no longer listed would empty every tile, with no
  // dropdown to clear it when one hospital is left: it is dropped once the list is in.
  useEffect(() => {
    // "" is no hospital chosen.
    const still = keptHospital(hospital || null, hospitals) ?? "";
    if (data && still !== hospital) setHospital(still);
  }, [data, hospital, hospitals]);
  // Tiles count the tab's cases at the chosen hospital, whatever tile is on.
  const inView = useMemo(() => atHospital(inTab(data ?? [], tab), hospital), [data, tab, hospital]);
  const rows = useMemo(() => filterCases(inView, tile, search, hospital), [inView, tile, search, hospital]);
  const view: ListView = { tab, tile, hospital, search };
  const empty = data && data.length > 0 && rows.length === 0 ? emptyList(data, view) : null;
  const tiles: Array<{ key: CaseTile | null; label: string; count: number }> = [
    { key: null, label: ALL_TILE[tab], count: inView.length },
    ...TILES[tab].map((t) => ({ ...t, count: tileCount(inView, t.key, hospital) })),
  ];
  // A refresh can shorten the list below the page she is on. She is on the last one then, and stays there when it grows again.
  const page = Math.min(chosenPage, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1));
  if (data && pageOf === narrowed && page !== chosenPage) setPage(page);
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
        <Tab value="open" label={TAB_LABEL.open} sx={{ textTransform: "none" }} />
        <Tab value="completed" label={TAB_LABEL.completed} sx={{ textTransform: "none" }} />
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
            placeholder="Search by Case ID"
            inputProps={{ "aria-label": "Search by Case ID" }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" color="action" />
                </InputAdornment>
              ),
              endAdornment: search ? (
                <InputAdornment position="end">
                  <IconButton aria-label="Clear search" size="small" edge="end" onClick={() => setSearch("")}>
                    <ClearIcon fontSize="small" />
                  </IconButton>
                </InputAdornment>
              ) : null,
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
            {/* useAsync keeps only the message: the sign-in clients' no-token errors, or the server's 401. */}
            {NO_TOKEN.has(error) || /status code 401$/.test(error) ? SIGN_IN_ENDED : `The list could not be loaded: ${error}. Reload to try again.`}
          </Alert>
        )}
        {data?.length === 0 && (
          <Typography color="text.secondary" sx={{ p: 5, textAlign: "center" }}>
            No woman has been referred to a hospital in your area yet. Referrals to a hospital typed in by name are not listed here.
          </Typography>
        )}
        {empty && (
          <Stack alignItems="center" spacing={1} sx={{ p: 5, textAlign: "center" }}>
            <Typography color="text.secondary">{empty.text}</Typography>
            {empty.found && <Typography color="text.secondary">{empty.found}</Typography>}
            {search.trim() && (
              <Button size="small" variant="outlined" onClick={() => setSearch("")}>
                Clear search
              </Button>
            )}
          </Stack>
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
                  <Typography sx={{ fontWeight: 700 }}>{c.caseId ?? "—"}</Typography>
                  <RiskPill risk={c.risk} />
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                  {screened(c)}
                  {c.age != null ? ` · ${c.age} years` : ""}
                </Typography>
                <Typography variant="body2" sx={{ mt: 0.5 }}>
                  {referral(c)}
                </Typography>
                <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: "wrap", alignItems: "flex-start", rowGap: 0.5 }}>
                  <FormStatusPill status={c.assessment} />
                  <ImagingStatusPills status={c.imaging} biopsy={c.biopsyWait} />
                  <ClinicianStatusPill status={c.clinician} waitsForImaging={c.clinicianWaitsForImaging} />
                  {c.unsent.length > 0 && <UnsentPill forms={c.unsent} />}
                </Stack>
                <EarlierCases of={c} />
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
                  <TableCell>Case ID</TableCell>
                  <TableCell>Screening date</TableCell>
                  <TableCell>Age</TableCell>
                  <TableCell>AI risk</TableCell>
                  <TableCell>Referral</TableCell>
                  <TableCell>Detailed assessment</TableCell>
                  <TableCell>Imaging &amp; reports</TableCell>
                  <TableCell>Clinician review</TableCell>
                  <TableCell>Next pending</TableCell>
                  <TableCell />
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((c, i) => (
                  <TableRow key={c.screeningUuid} hover onClick={() => open(c)} sx={{ cursor: "pointer" }}>
                    <TableCell>{page * PAGE_SIZE + i + 1}</TableCell>
                    <TableCell sx={{ fontWeight: 600 }}>{c.caseId ?? "—"}</TableCell>
                    <TableCell sx={{ whiteSpace: "nowrap" }}>{screened(c)}</TableCell>
                    <TableCell>{c.age ?? "—"}</TableCell>
                    <TableCell>
                      <RiskPill risk={c.risk} />
                    </TableCell>
                    <TableCell>{referral(c)}</TableCell>
                    <TableCell>
                      <FormCell of={c} form="assessment">
                        <FormStatusPill status={c.assessment} />
                      </FormCell>
                    </TableCell>
                    <TableCell>
                      <FormCell of={c} form="imaging">
                        <ImagingStatusPills status={c.imaging} biopsy={c.biopsyWait} />
                        <EarlierCases of={c} />
                      </FormCell>
                    </TableCell>
                    <TableCell>
                      <FormCell of={c} form="clinician">
                        <ClinicianStatusPill status={c.clinician} waitsForImaging={c.clinicianWaitsForImaging} />
                      </FormCell>
                    </TableCell>
                    <TableCell>{nextText(c)}</TableCell>
                    <TableCell align="right">
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={(event) => {
                          // The row opens the case too: opened twice, it is twice in the history, and the first Back stays on it.
                          event.stopPropagation();
                          open(c);
                        }}
                      >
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
