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
  ToggleButton,
  ToggleButtonGroup,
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
import { filterCases, pendingCount, type BreastCase, type CaseFilter } from "@/breast/breastList";
import { loadBreastCases } from "@/breast/loadBreastCases";
import { FormStatusPill, RiskPill } from "@/breast/ui";
import { useAsync } from "@/hooks/useAsync";

// Laid out as the oral review lists are (components/EncounterList.tsx): the same table, paging,
// filters, loading rows and phone cards (PE-316).

const FILTERS: Array<{ key: CaseFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "awaiting", label: "Awaiting assessment" },
  { key: "assessed", label: "Assessed" },
];

const PAGE_SIZE = 50;

function referral(c: BreastCase): string {
  return c.hospital ? `${c.hospital} · ${c.reason}` : c.reason;
}

const screened = (c: BreastCase) => format(new Date(c.screenedOn), "dd MMM yyyy");

export function BreastListPage() {
  const { state } = useAuth();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [filter, setFilter] = useState<CaseFilter>("all");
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
  const rows = useMemo(
    () => filterCases(data ?? [], filter, search).filter((c) => !hospital || c.hospital === hospital),
    [data, filter, search, hospital],
  );
  // A narrower list starts again from its first page.
  useEffect(() => setPage(0), [filter, search, hospital]);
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
          {data ? ` · ${data.length} referred · ${pendingCount(data)} awaiting assessment` : ""}
        </Typography>
      </Box>

      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={2} alignItems={{ md: "center" }}>
          <TextField
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by Subject ID or hospital"
            inputProps={{ "aria-label": "Search by Subject ID or hospital" }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
            sx={{ width: { xs: "100%", md: 320 } }}
          />
          <ToggleButtonGroup
            size="small"
            exclusive
            value={filter}
            onChange={(_, next: CaseFilter | null) => next && setFilter(next)}
            aria-label="Filter the list"
          >
            {FILTERS.map((f) => (
              <ToggleButton key={f.key} value={f.key} sx={{ textTransform: "none", px: 1.5 }}>
                {f.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          {hospitals.length > 0 && (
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
            {data.length === 0 ? "No woman has been referred yet." : "No woman matches this filter."}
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
                  <FormStatusPill status={c.clinician} />
                </Stack>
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
                  <TableCell>Additional assessment</TableCell>
                  <TableCell>Clinician assessment</TableCell>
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
                      <FormStatusPill status={c.clinician} />
                    </TableCell>
                    <TableCell align="right">
                      <Button size="small" variant="outlined" onClick={() => open(c)}>
                        Open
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
