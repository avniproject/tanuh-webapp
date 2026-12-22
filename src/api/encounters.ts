import axios from "axios";
import { http } from "@/auth/httpClient";
import {
  EDGE_AI_VERDICT_CONCEPT,
  ENCOUNTER_ID_CONCEPT,
  ENCOUNTER_TYPE,
  IN_REVIEW_BY_CONCEPT,
  IN_REVIEW_SINCE_CONCEPT,
  OCSHR_CALL_MADE_CONCEPT,
  OCSHR_ERROR_CONCEPT,
  OCSHR_RESULT_CONCEPT,
  OCSHR_STATUS_CONCEPT,
  QC_STATUS_CONCEPT,
  RANDOM_SAMPLE_ID_CONCEPT,
  MODEL_RESULT_CONCEPT,
  MODEL_RUN_TIME_CONCEPT,
  MODEL_STATUS_CONCEPT,
  MODEL_VERSION_CONCEPT,
  PLACE_OF_REFERRAL_CONCEPT,
  REVIEW_CATEGORY_CONCEPT,
  REVIEW_CONCEPTS,
  REVIEWED_ORAL_SCREENING_CONCEPT,
  deriveWorkerOpinion,
  readModelResult,
  readModelRunTime,
  readModelStatus,
  readModelVersion,
  readObs,
  readReviewCategory,
  type WorkerOpinion,
} from "@/constants/tanuhConcepts";
import { deriveEdgeVerdict, deriveFlwPositive, type EdgeVerdict } from "./caseSignals";
import { getConcept, resetConceptCache } from "./concepts";
import { idbDel, idbGet, idbUpdate } from "./idbStore";
import { buildScheduledVisitRequest, type ScheduleEncounterBody } from "./scheduledVisit";
import type { EncounterApiResponse, PagedResponse } from "./types";
import type { MeResponse } from "@/auth/authContext";

const EPOCH = "2000-01-01T00:00:00.000Z";

// A stored row: the trimmed encounter, plus the worker's opinion and the queue's two signals worked out before the
// photo groups are dropped. edgeVerdict is null when it was derived and there is none. formVersion: a breast form's
// saved version, worked out before its other answers are dropped (breast/version.ts).
export type CachedEncounter = EncounterApiResponse & {
  workerOpinion?: WorkerOpinion;
  flwPositive?: boolean;
  edgeVerdict?: EdgeVerdict | null;
  formVersion?: string | null;
};

interface ListParams {
  encounterType: string;
  subjectId?: string;
  // Server-side observation filter (stock /api/encounters `concepts` param):
  // keys are concept NAMES, values are compared against the RAW stored
  // observation — for a single-select Coded concept that is the answer
  // concept's uuid, not its display name.
  concepts?: Record<string, string>;
  // Lower bound of the server's lastModified window (rows changed strictly after it). Defaults to
  // EPOCH (everything). The delta cache passes its watermark here to fetch only
  // rows changed since the last sweep.
  lastModifiedDateTime?: string;
  // Upper bound of the window (exclusive on the server). Defaults to the padded now below.
  now?: string;
  page?: number;
  size?: number;
}

export async function listEncounters(params: ListParams): Promise<PagedResponse<EncounterApiResponse>> {
  // `now` is the required upper bound of the server's lastModified window.
  // Pad it forward so a clinician machine with a slow clock cannot hide
  // recently-synced encounters.
  const now = params.now ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const response = await http.get<PagedResponse<EncounterApiResponse>>("/api/encounters", {
    params: {
      lastModifiedDateTime: params.lastModifiedDateTime ?? EPOCH,
      now,
      encounterType: params.encounterType,
      subjectId: params.subjectId,
      concepts: params.concepts ? JSON.stringify(params.concepts) : undefined,
      page: params.page ?? 0,
      size: params.size ?? 50,
    },
  });
  return response.data;
}

interface ProgramListParams {
  encounterType: string;
  programEnrolmentId?: string;
  concepts?: Record<string, string>;
  lastModifiedDateTime?: string;
  now?: string;
  page?: number;
  size?: number;
}

/**
 * The PROGRAM-encounter twin of listEncounters (GET /api/programEncounters) —
 * an org can record the same encounter types inside a program (Tanuh Staging:
 * NCD, PE-83). It has no subjectId filter; a subject's program visits are found
 * through their enrolment. The server silently DROPS an encounterType or
 * programEnrolmentId it cannot resolve and answers with org-wide rows, so the
 * page is re-filtered here. totalPages still counts the server's pages, which is
 * what the callers page by. An org with no program visits gets an empty page —
 * the ViewVisit check only runs on the types a page actually returns.
 */
export async function listProgramEncounters(
  params: ProgramListParams,
): Promise<PagedResponse<EncounterApiResponse>> {
  const now = params.now ?? new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const response = await http.get<PagedResponse<EncounterApiResponse>>("/api/programEncounters", {
    params: {
      lastModifiedDateTime: params.lastModifiedDateTime ?? EPOCH,
      now,
      encounterType: params.encounterType,
      programEnrolmentId: params.programEnrolmentId,
      concepts: params.concepts ? JSON.stringify(params.concepts) : undefined,
      page: params.page ?? 0,
      size: params.size ?? 50,
    },
  });
  const data = response.data;
  return {
    ...data,
    content: data.content.filter(
      (e) =>
        e["Encounter type"] === params.encounterType &&
        (!params.programEnrolmentId || e["Enrolment ID"] === params.programEnrolmentId),
    ),
  };
}

export function isProgramEncounter(encounter: EncounterApiResponse): boolean {
  return !!encounter["Enrolment ID"];
}

export async function getEncounter(uuid: string): Promise<EncounterApiResponse> {
  try {
    const response = await http.get<EncounterApiResponse>(`/api/encounter/${uuid}`);
    return response.data;
  } catch (err) {
    // A program visit is not in the standalone table: the standalone endpoint
    // answers 404, and the same uuid is read from the program endpoint.
    if (!(axios.isAxiosError(err) && err.response?.status === 404)) throw err;
  }
  const response = await http.get<EncounterApiResponse>(`/api/programEncounter/${uuid}`);
  return response.data;
}

/**
 * The visits of one type that belong with `anchor` (a review): for a standalone
 * anchor its subject's standalone visits; for a program anchor the visits of
 * its own enrolment, which is also the set the mobile rules count in.
 */
export async function listVisitsFor(
  anchor: EncounterApiResponse,
  encounterType: string,
): Promise<EncounterApiResponse[]> {
  // size must comfortably exceed any real per-subject count: the API pages by
  // lastModified, so a small page can miss encounters.
  if (isProgramEncounter(anchor)) {
    const res = await listProgramEncounters({ encounterType, programEnrolmentId: anchor["Enrolment ID"], size: 50 });
    return res.content;
  }
  const res = await listEncounters({ encounterType, subjectId: anchor["Subject ID"], size: 50 });
  return res.content;
}

export interface UpsertEncounterBody {
  "Encounter type": string;
  "Subject ID": string;
  // null keeps a planned visit planned (a hold write).
  "Encounter date time": string | null;
  // The PUT overwrites the schedule window with whatever is sent, null
  // included — completing a scheduled visit must send its dates back.
  "Earliest scheduled date"?: string | null;
  "Max scheduled date"?: string | null;
  // A review created from a screening's page (tanuh-webapp#5): "review-<screening uuid>". The POST upserts by it.
  "External ID"?: string;
  observations: Record<string, unknown>;
}

/**
 * When `uuid` is provided, transitions an existing encounter (typically a
 * scheduled one) into a completed state via `PUT /api/encounter/{uuid}`.
 * When `uuid` is null, POSTs a brand-new encounter. The Tanuh Clinician
 * Review flow always passes the scheduled review's UUID so the same row is
 * updated rather than a duplicate being created.
 */
export async function submitEncounter(
  uuid: string | null,
  body: UpsertEncounterBody,
  options: { program?: boolean } = {},
): Promise<EncounterApiResponse> {
  // The avni-server PUT/POST handler always calls
  // `createObservations(request.getCancelObservations())` and NPEs if the
  // field is null. Always send an empty cancelObservations so we never hit
  // that path — we're never cancelling here, only completing.
  const payload = { cancelObservations: {}, ...body };
  if (uuid && options.program) {
    // A program visit is completed on the program endpoint. It needs no
    // enrolment on PUT and has no "Subject ID" field.
    const { "Subject ID": _subject, ...programPayload } = payload;
    void _subject;
    const response = await http.put<EncounterApiResponse>(`/api/programEncounter/${uuid}`, programPayload);
    return response.data;
  }
  if (uuid) {
    const response = await http.put<EncounterApiResponse>(`/api/encounter/${uuid}`, payload);
    return response.data;
  }
  const response = await http.post<EncounterApiResponse>("/api/encounter", payload);
  return response.data;
}

// PE-249 (FW3): the fields a PATCH sets. Only the keys sent are changed, and a null observation is removed.
// The server's privilege check reads the encounter type, so it is always sent.
export interface PatchEncounterBody {
  "Encounter type": string;
  "Encounter date time"?: string;
  "External ID"?: string;
  observations: Record<string, unknown>;
}

/**
 * PATCH /api/encounter/{uuid} (avni-server 18.2 and 18.3, GeneralEncounterApiController): sets only the fields sent.
 * Observations are merged into the stored ones, and a null value removes one. Unlike the PUT in submitEncounter,
 * which replaces the whole observation set and the schedule dates, this leaves alone every observation and field
 * the body does not name. Standalone encounters only: the programme endpoint has no PATCH.
 */
export async function patchEncounter(uuid: string, body: PatchEncounterBody): Promise<EncounterApiResponse> {
  const response = await http.patch<EncounterApiResponse>(`/api/encounter/${uuid}`, body);
  return response.data;
}

interface AvniEntityResponse {
  success: boolean;
  errorMessage?: string;
}

/**
 * Creates a *scheduled* (not yet performed) visit on the web save endpoint
 * avni-webapp uses — POST /web/encounters, or /web/programEncounters inside an
 * enrolment — because the external /api/encounter request has no `name` and
 * leaves the visit nameless (PE-125). Workers in the subject's catchment see
 * it on mobile as a planned visit and complete it there.
 */
export async function scheduleEncounter(visit: ScheduleEncounterBody): Promise<void> {
  const { url, body } = buildScheduledVisitRequest(visit, crypto.randomUUID());
  // The web save answers 200 with success=false on a refusal (e.g. the subject
  // is outside the user's catchment), so the flag is the outcome, not the status.
  const response = await http.post<AvniEntityResponse>(url, body);
  if (!response.data.success) {
    throw new Error(response.data.errorMessage || `${url} refused the visit`);
  }
}

/**
 * A scheduled visit in Avni: has an earliest visit time, but encounter has
 * not been completed and was not cancelled.
 */
export function isScheduled(encounter: EncounterApiResponse): boolean {
  return (
    encounter["Encounter date time"] == null &&
    encounter["Cancel date time"] == null &&
    encounter["Earliest scheduled date"] != null &&
    !encounter.Voided
  );
}

export function isCompleted(encounter: EncounterApiResponse): boolean {
  return encounter["Encounter date time"] != null && !encounter.Voided;
}

/**
 * Next Encounter ID for an encounter being completed, mirroring the mobile
 * decision rule: sequence = max(count of the subject's other performed
 * encounters of the type, highest numeric suffix already issued) + 1, so a
 * voided mid-sequence encounter can never cause a number to be re-issued.
 * Returns null when the subject has no Patient ID — like the rule, no id is
 * written at all in that case.
 */
export function computeNextEncounterId(
  patientId: string | null | undefined,
  typeCode: string,
  siblings: EncounterApiResponse[],
  selfUuid: string,
): string | null {
  if (!patientId) return null;
  const performed = siblings.filter(
    (e) => e.ID !== selfUuid && !e.Voided && e["Encounter date time"] != null,
  );
  let sequence = performed.length;
  for (const e of performed) {
    const previousId = readObs<string>(e.observations ?? {}, ENCOUNTER_ID_CONCEPT);
    const match = previousId?.match(/(\d+)\s*$/);
    if (match && parseInt(match[1], 10) > sequence) sequence = parseInt(match[1], 10);
  }
  return patientId + typeCode + String(sequence + 1).padStart(3, "0");
}

// ---------------------------------------------------------------------------
// Org-wide encounter sweeps. The list tabs remount on every tab switch and
// each mount needs the same data (High Risk set, latest screening per
// subject), so results are cached for a short TTL; a successful review submit
// invalidates so fresh work shows immediately. PAGE_CAP bounds every sweep:
// if the org outgrows it, the lookup must move server-side (CPG-2170), not
// the cap raised — the sweep API pages oldest-first, so past the cap it is
// the NEWEST encounters that would go missing.
// ---------------------------------------------------------------------------
const SWEEP_PAGE_CAP = 30;
const SWEEP_PAGE_SIZE = 100;
const SWEEP_TTL_MS = 60 * 1000;

const sweepCache = new Map<string, { at: number; promise: Promise<EncounterApiResponse[]> }>();

// Call after any write that changes encounters (review submit) so the list
// tabs stop serving pre-write cached sweeps.
export function invalidateEncounterSweeps(): void {
  sweepCache.clear();
  invalidateCachedEncounters();
}

// Where an encounter lives: the standalone table (/api/encounters) or inside a
// program enrolment (/api/programEncounters). Both hold the same encounter types
// on an org that records them in a program; every org-wide read takes both.
type EncounterSource = "standalone" | "program";
const SOURCES: EncounterSource[] = ["standalone", "program"];

function listFromSource(
  source: EncounterSource,
  params: Pick<ListParams, "encounterType" | "concepts" | "lastModifiedDateTime" | "now" | "page" | "size">,
): Promise<PagedResponse<EncounterApiResponse>> {
  return source === "program" ? listProgramEncounters(params) : listEncounters(params);
}

async function sweepSource(
  source: EncounterSource,
  encounterType: string,
  concepts?: Record<string, string>,
): Promise<EncounterApiResponse[]> {
  const all: EncounterApiResponse[] = [];
  for (let page = 0; page < SWEEP_PAGE_CAP; page++) {
    const res = await listFromSource(source, { encounterType, concepts, page, size: SWEEP_PAGE_SIZE });
    all.push(...res.content);
    if (page + 1 >= res.totalPages) break;
  }
  return all;
}

export function sweepEncounters(
  encounterType: string,
  concepts?: Record<string, string>,
): Promise<EncounterApiResponse[]> {
  const key = concepts ? `${encounterType}|${JSON.stringify(concepts)}` : encounterType;
  const cached = sweepCache.get(key);
  if (cached && Date.now() - cached.at < SWEEP_TTL_MS) return cached.promise;
  const promise = (async () => {
    const parts = await Promise.all(SOURCES.map((source) => sweepSource(source, encounterType, concepts)));
    return parts.flat();
  })();
  sweepCache.set(key, { at: Date.now(), promise });
  promise.catch(() => sweepCache.delete(key));
  return promise;
}

// Every PROGRAM encounter of a type with full observations (the list tabs'
// program rows read the screening's Place of referral), memoised in the same
// sweep cache so a review submit or a sign-in change clears it too.
export function sweepProgramEncounters(encounterType: string): Promise<EncounterApiResponse[]> {
  const key = `program|${encounterType}`;
  const cached = sweepCache.get(key);
  if (cached && Date.now() - cached.at < SWEEP_TTL_MS) return cached.promise;
  const promise = sweepSource("program", encounterType);
  sweepCache.set(key, { at: Date.now(), promise });
  promise.catch(() => sweepCache.delete(key));
  return promise;
}

// ---------------------------------------------------------------------------
// Persistent + delta-updated encounter cache (warm replacement for the
// unfiltered sweepEncounters above).
//
// A completed encounter's observations, dates and pairing stamp never change,
// so instead of re-sweeping the whole org on every list load we persist the
// swept rows in IndexedDB and, on the next load, fetch only the rows changed
// since the last sweep (the stock /api/encounters `lastModifiedDateTime`
// window) and merge. First load is a full sweep (cold cache); every load after
// transfers only the delta.
//
// Correctness: the server takes rows with `last_modified_date_time` strictly after
// from and strictly before to, ordered oldest-first, so re-requesting from the stored watermark
// (minus a small overlap) and upserting by ID cannot drop a row that ties on a
// timestamp boundary. Voids arrive in the delta as Voided=true and upsert over
// the cached copy; the pairing consumers already filter voided. Hard deletes
// (rare in Avni — voiding is the norm) are not reconciled.
//
// Rows are trimmed to only the fields getReviewScreeningPairing /
// getLatestScreeningInfoBySubject read, so the store stays small (no image
// group / photo-URL arrays). Bump CACHE_SCHEMA if that field set changes.
// Schema history: 1 = Encounter ID + Reviewed Oral Screening; 2 = + Data Quality
// and AI Risk Assessment (PE-96); 3 = + the high-risk model's five values, Place of
// referral and the worker's opinion (tanuh-webapp#4). PE-136 took Data Quality and AI
// Risk Assessment out of 3 before it shipped; a smaller set needs no reload, since
// nothing reads what a stored row carries beyond it. 4 = + the review queue's values (PE-249): OCSHR Model Result,
// Random Sample ID, Egde AI Final Verdict and the In review by / since marker, with the FLW and AI signals derived
// before the photo groups go. 5 = + OCSHR Call Made, OCSHR Model Status, OCSHR Model Error and QC status (PE-250), so
// the list can tell a case the OCSHR model will never score from one still pending. 6 = same fields: 23,097 bulk test
// visits were deleted from Tanuh UAT on 30 Nov 2026 (data-fixes Tanuh/uat_delete_bulk_oral_screening_visits_25-27nov.sql),
// and a stored copy never learns of a deleted row, so every browser reads again. 7, the reviews' copy alone
// (REVIEW_CACHE_SCHEMA) = + a review's Provisional diagnosis and its sub-type, for the Completed tab's Clinician's
// conclusion (PE-391); the screenings' copy, the long read, stays at 6. A mismatch below discards the
// persisted rows and the watermark, so the next load is one cold full sweep — the
// intended migration.
// ---------------------------------------------------------------------------
export const CACHE_SCHEMA = 6;
export const REVIEW_CACHE_SCHEMA = 7;
export const cacheSchemaFor = (encounterType: string): number =>
  encounterType === ENCOUNTER_TYPE.clinicianReviewForm.name ? REVIEW_CACHE_SCHEMA : CACHE_SCHEMA;
const CACHED_OBS_REFS = [
  ENCOUNTER_ID_CONCEPT,
  REVIEWED_ORAL_SCREENING_CONCEPT,
  MODEL_RESULT_CONCEPT,
  MODEL_STATUS_CONCEPT,
  MODEL_VERSION_CONCEPT,
  MODEL_RUN_TIME_CONCEPT,
  REVIEW_CATEGORY_CONCEPT,
  PLACE_OF_REFERRAL_CONCEPT,
  OCSHR_RESULT_CONCEPT,
  RANDOM_SAMPLE_ID_CONCEPT,
  EDGE_AI_VERDICT_CONCEPT,
  IN_REVIEW_BY_CONCEPT,
  IN_REVIEW_SINCE_CONCEPT,
  OCSHR_CALL_MADE_CONCEPT,
  OCSHR_STATUS_CONCEPT,
  OCSHR_ERROR_CONCEPT,
  QC_STATUS_CONCEPT,
  REVIEW_CONCEPTS.provisionalDiagnosis,
  REVIEW_CONCEPTS.provisionalSubType,
] as const;
const CACHE_OVERLAP_MS = 5 * 60 * 1000;
// A long read hands over what it has read every this many requests, so it is saved as it goes (PE-304).
const CHECKPOINT_EVERY = 20;
// The shared client has no timeout. A request the server never answers fails the read after this long, so a read
// still running, which every later call waits for, cannot hold the store until the page is reloaded.
export const STORE_REQUEST_TIMEOUT_MS = 120 * 1000;

export function withTimeout<T>(request: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The server did not answer within ${ms / 1000} s`)), ms);
    request.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
const CACHE_COLD_PAGE_CAP = 200; // ~20k rows; one-time cold-start guard
const CACHE_PAGE_SIZE = 100;
// The persisted rows belong to whoever fetched them. Both Tanuh orgs sit on the
// same Avni server behind this origin, so under the unscoped v1 key a UAT
// sign-in poured org-1071 rows into the prod store and carried its watermark
// past the prod rows created meanwhile — those never arrived (prod, 2026-09-11).
const CACHE_KEY_PREFIX = "enc-cache:v2";
const LEGACY_CACHE_KEY_PREFIX = "enc-cache";

let cacheScope: string | null = null;

// Called by AuthProvider once /me has answered. A different sign-in (other
// org or user) gets its own persisted store and drops the in-memory memos.
export function bindEncounterCacheScope(
  user: Pick<MeResponse, "organisationId" | "organisationName" | "userUUID" | "username">,
): void {
  const scope = `${user.organisationId ?? user.organisationName ?? "org"}:${user.userUUID ?? user.username}`;
  if (scope !== cacheScope) {
    invalidateEncounterSweeps();
    resetConceptCache(); // concept answers and the model probe are org-scoped too
  }
  cacheScope = scope;
}

// The signed-in scope (organisation and user), for state kept per sign-in such as the list's session state.
export function getEncounterCacheScope(): string | null {
  return cacheScope;
}

export function clearEncounterCacheScope(): void {
  cacheScope = null;
  invalidateEncounterSweeps();
  resetConceptCache();
}

export interface CachedEncounters {
  schema: number;
  watermark: string; // max "Last modified at" seen so far, ISO
  records: CachedEncounter[];
}

// Keep only the fields the pairing/screening-info consumers read; drop the rest
// (notably the heavy repeatable image groups) so the persisted set stays tiny.
export function trimForCache(e: EncounterApiResponse): CachedEncounter {
  return {
    ...keepAnswers(
      e,
      CACHED_OBS_REFS.map((ref) => ref.name),
    ),
    workerOpinion: deriveWorkerOpinion(e.observations ?? {}),
    flwPositive: deriveFlwPositive(e.observations ?? {}),
    edgeVerdict: deriveEdgeVerdict(e.observations ?? {}) ?? null,
  };
}

/** A visit with only the named answers, its dates, its subject and who created it; the rest, photos among it, is dropped. */
export function keepAnswers(e: EncounterApiResponse, names: readonly string[]): CachedEncounter {
  const obs: Record<string, unknown> = {};
  for (const name of names) {
    const v = e.observations?.[name];
    if (v !== undefined) obs[name] = v;
  }
  return {
    ID: e.ID,
    "Subject ID": e["Subject ID"],
    "Subject external ID": e["Subject external ID"],
    "Subject type": e["Subject type"],
    Voided: e.Voided,
    "External ID": e["External ID"],
    "Encounter type": e["Encounter type"],
    "Encounter date time": e["Encounter date time"],
    "Earliest scheduled date": e["Earliest scheduled date"],
    "Max scheduled date": e["Max scheduled date"],
    "Cancel date time": e["Cancel date time"],
    ...(e["Enrolment ID"] ? { "Enrolment ID": e["Enrolment ID"] } : {}),
    observations: obs,
    audit: {
      "Created at": e.audit?.["Created at"],
      "Created by": e.audit?.["Created by"],
      "Last modified at": e.audit?.["Last modified at"],
    },
  };
}

export type EncounterLister = (p: {
  lastModifiedDateTime: string;
  now?: string;
  page: number;
  size: number;
}) => Promise<PagedResponse<EncounterApiResponse>>;

/**
 * Every row changed after `since`, read by time rather than by offset: offset pages over (last modified, id) shift
 * when the job writes a row the load has already read, one row is skipped, and the watermark then moves past it for
 * good (tanuh-webapp#4). Each full page moves `since` to its last row's time less 1 ms, so the next read repeats that
 * millisecond (duplicates merge by ID). When a whole page shares one millisecond, that millisecond is read on its own
 * by offset, in passes from the first page, until a pass finds nothing new: a write moves its row out and shifts the
 * rest back, and the next pass picks up whatever moved. That read has its own bound, three reads per page of the
 * millisecond plus two, so a bulk-stamped millisecond is never cut off by `requestCap`; were it cut off, the watermark
 * would stay on that millisecond and every later load would stop at the same place. `requestCap` bounds the time
 * pages; past it the rows read so far are returned and the next load continues from their watermark.
 */
export async function fetchEncountersSince(
  list: EncounterLister,
  since: string,
  pageSize: number = CACHE_PAGE_SIZE,
  requestCap: number = CACHE_COLD_PAGE_CAP,
  onCheckpoint?: (rows: EncounterApiResponse[], watermark: string) => void,
): Promise<EncounterApiResponse[]> {
  const fetched = new Map<string, EncounterApiResponse>();
  const read = async (p: { lastModifiedDateTime: string; now?: string; page: number }) => {
    const res = await withTimeout(list({ ...p, size: pageSize }), STORE_REQUEST_TIMEOUT_MS);
    for (const e of res.content) fetched.set(e.ID, e);
    return res;
  };
  const readMillisecond = async (ms: number) => {
    const window = { lastModifiedDateTime: new Date(ms - 1).toISOString(), now: new Date(ms + 1).toISOString() };
    let budget = 2;
    let used = 0;
    let foundInPass = true;
    while (foundInPass && used < budget) {
      foundInPass = false;
      for (let pageNumber = 0; used < budget; pageNumber++) {
        const before = fetched.size;
        const res = await read({ ...window, page: pageNumber });
        used++;
        budget = Math.max(budget, 3 * res.totalPages + 2);
        if (fetched.size > before) foundInPass = true;
        if (res.content.length < pageSize) break;
      }
    }
  };
  let from = since;
  for (let requests = 0; requests < requestCap; requests++) {
    const page = (await read({ lastModifiedDateTime: from, page: 0 })).content;
    if (page.length < pageSize) break;
    const lastMs = Date.parse(page[page.length - 1].audit?.["Last modified at"] ?? "");
    if (Number.isNaN(lastMs)) break;
    const next = new Date(lastMs - 1).toISOString();
    if (next !== from) {
      from = next;
    } else {
      // The whole page shares one millisecond: read all of it on its own, then move past it.
      await readMillisecond(lastMs);
      from = new Date(lastMs).toISOString();
    }
    // Every row changed at or before `from` has been read: the next request asks for those changed after it.
    if ((requests + 1) % CHECKPOINT_EVERY === 0) onCheckpoint?.([...fetched.values()], from);
  }
  return [...fetched.values()];
}

// One read per type. A read still running is never dropped or expired: a call during it joins it, and a call after an
// invalidate (a press, a take, a release, a submit) waits for it to end and then reads the changes (PE-304: such a
// call used to start a second read of 20,000 screenings beside the first). A finished read is reused for
// SWEEP_TTL_MS after it ends. `stale` marks a read invalidated since it started. A read that fails, or whose request
// gets no answer within STORE_REQUEST_TIMEOUT_MS, is not kept.
interface CachedLayer {
  promise: Promise<CachedEncounter[]>;
  settledAt: number | null;
  stale: boolean;
}
const cachedLayerMemo = new Map<string, CachedLayer>();

/**
 * Warm-cache + delta replacement for `sweepEncounters(type)` (unfiltered). Reads
 * the type's full org set from IndexedDB and tops it up with only the rows
 * changed since the last call, so repeat list loads no longer re-sweep the org.
 * On any storage failure it still returns a correct set (a full fetch), just
 * without the persistence benefit. `shape` says what a stored row keeps and which
 * format number its copy carries; the oral visits keep the default. A type is
 * always read with one shape: its stored copy and its read in memory are kept by type.
 */
export function getCachedEncounters(
  encounterType: string,
  shape: StoreShape = oralShape(encounterType),
): Promise<CachedEncounter[]> {
  const memo = cachedLayerMemo.get(encounterType);
  const running = memo?.settledAt === null;
  if (memo && !memo.stale && (running || Date.now() - (memo.settledAt ?? 0) < SWEEP_TTL_MS)) return memo.promise;
  const after = memo && running ? memo.promise.then(noop, noop) : Promise.resolve();
  const layer: CachedLayer = { settledAt: null, stale: false, promise: Promise.resolve([]) };
  layer.promise = after
    .then(() => Promise.all(SOURCES.map((source) => cachedFromSource(source, encounterType, shape))))
    .then((parts) => parts.flat());
  layer.promise.then(
    () => {
      layer.settledAt = Date.now();
    },
    () => {
      if (cachedLayerMemo.get(encounterType) === layer) cachedLayerMemo.delete(encounterType);
    },
  );
  cachedLayerMemo.set(encounterType, layer);
  return layer.promise;
}

const noop = () => {};

/** What one type's stored copy keeps of each row, and the format number that copy carries. */
export interface StoreShape {
  schema: number;
  trim: (e: EncounterApiResponse) => CachedEncounter;
}
const oralShape = (encounterType: string): StoreShape => ({ schema: cacheSchemaFor(encounterType), trim: trimForCache });

// One source's persisted set + delta. The two sources are separate tables with
// their own lastModified order, so each keeps its own key and watermark. The
// standalone key is the one every existing browser already has (no schema bump,
// no cold reload); the program key is new and simply starts cold.
async function cachedFromSource(
  source: EncounterSource,
  encounterType: string,
  shape: StoreShape,
): Promise<CachedEncounter[]> {
  // No scope yet (list mounted before /me answered): full fetch, persist nothing.
  const typeKey = source === "program" ? `program:${encounterType}` : encounterType;
  const key = cacheScope ? `${CACHE_KEY_PREFIX}:${cacheScope}:${typeKey}` : null;
  let cached = key ? await idbGet<CachedEncounters>(key) : undefined;
  const schema = shape.schema;
  if (!cached || cached.schema !== schema) {
    cached = { schema, watermark: EPOCH, records: [] };
    // first scoped load in this browser: retire the unscoped v1 store
    if (key && source === "standalone") void idbDel(`${LEGACY_CACHE_KEY_PREFIX}:${encounterType}`);
  }
  return refreshStoredEncounters(
    cached,
    (p) => listFromSource(source, { encounterType, ...p }),
    key ? (next) => void idbUpdate<CachedEncounters>(key, (current) => keepNewerStored(current, next)) : noop,
    shape.trim,
  );
}

/**
 * What a save leaves stored (PE-304): every tab of the app saves the same stored copy, so a tab whose read started from
 * an older copy would save it over a newer one, and the next page would catch up every change since (on Tanuh UAT, two
 * and a half days). A copy that has read further, of the same schema, is kept: undefined writes nothing. Each copy holds
 * every change up to its watermark, so keeping the newer loses nothing.
 */
export function keepNewerStored(current: CachedEncounters | undefined, next: CachedEncounters): CachedEncounters | undefined {
  if (current?.schema === next.schema && Date.parse(current.watermark) > Date.parse(next.watermark)) return undefined;
  return next;
}

// The stored rows with the rows just read laid over them. The watermark is the one given, at a checkpoint, else the
// latest change seen.
function mergeStored(
  cached: CachedEncounters,
  fresh: EncounterApiResponse[],
  trim: StoreShape["trim"],
  watermark?: string,
): CachedEncounters {
  const byId = new Map(cached.records.map((r) => [r.ID, r]));
  let maxLm = Date.parse(cached.watermark);
  for (const e of fresh) {
    byId.set(e.ID, trim(e));
    const lm = Date.parse(e.audit?.["Last modified at"] ?? "");
    if (!Number.isNaN(lm) && lm > maxLm) maxLm = lm;
  }
  return {
    schema: cached.schema,
    watermark: watermark ?? (Number.isNaN(maxLm) ? EPOCH : new Date(maxLm).toISOString()),
    records: [...byId.values()],
  };
}

/**
 * The stored set topped up with the rows changed since its watermark (less the overlap), or read from the start when
 * there is none. Saved as the read goes, every CHECKPOINT_EVERY requests, and at the end, so a read cut short by a
 * reload or a failure carries on from its last save next time (PE-304).
 */
export async function refreshStoredEncounters(
  stored: CachedEncounters | undefined,
  list: EncounterLister,
  save: (next: CachedEncounters) => void,
  trim: StoreShape["trim"] = trimForCache,
): Promise<CachedEncounter[]> {
  const cached = stored ?? { schema: CACHE_SCHEMA, watermark: EPOCH, records: [] };
  const since =
    cached.watermark === EPOCH
      ? EPOCH
      : new Date(Date.parse(cached.watermark) - CACHE_OVERLAP_MS).toISOString();
  const fresh = await fetchEncountersSince(list, since, CACHE_PAGE_SIZE, CACHE_COLD_PAGE_CAP, (read, watermark) =>
    save(mergeStored(cached, read, trim, watermark)),
  );
  const next = mergeStored(cached, fresh, trim);
  save(next);
  return next.records;
}

// Mark the in-memory reads stale so the next getCachedEncounters call issues a fresh
// delta fetch (e.g. right after a review submit), after any read still running. The
// persistent store is kept — the delta picks up the just-written row via its bumped lastModified.
export function invalidateCachedEncounters(): void {
  for (const layer of cachedLayerMemo.values()) layer.stale = true;
}

/**
 * Uuids of completed encounters whose single-select Coded observation equals
 * the given answer — the completed list's High Risk filter/count. Filtering
 * happens SERVER-side via the stock `concepts` param (the stored value is the
 * answer concept's uuid, resolved from the cached concept answers), so the
 * sweep only transfers matching encounters.
 */
export async function findCompletedEncounterUuidsWithCodedValue(
  encounterType: string,
  concept: { name: string; uuid: string },
  answerName: string,
): Promise<Set<string>> {
  const { answers } = await getConcept(concept.uuid);
  const answer = answers.find((a) => a.name === answerName);
  if (!answer) return new Set();
  const matching = await sweepEncounters(encounterType, { [concept.name]: answer.uuid });
  return new Set(matching.filter(isCompleted).map((e) => e.ID));
}

export interface LatestScreeningInfo {
  screeningUuid: string;
  screeningDate: string;
  caseId: string;
  encounterId: string;
  healthWorker: string;
  // tanuh-webapp#4: the high-risk model's values on the screening, where the job has written them.
  modelResult?: string;
  modelStatus?: string;
  modelVersion?: string;
  modelRunTime?: string;
  reviewCategory?: string;
  workerOpinion?: WorkerOpinion;
}

// Sortable creation key. A completed Oral Screening schedules its review
// immediately, so ordering both by creation time keeps a subject's screenings
// and reviews aligned for index pairing.
function createdAtKey(e: EncounterApiResponse): string {
  return e.audit?.["Created at"] ?? e["Encounter date time"] ?? e["Earliest scheduled date"] ?? "";
}

function toScreeningInfo(screening: CachedEncounter): LatestScreeningInfo {
  const obs = screening.observations ?? {};
  return {
    screeningUuid: screening.ID,
    screeningDate: screening["Encounter date time"] ?? "",
    caseId: screening["Subject external ID"] ?? "",
    encounterId: readObs<string>(obs, ENCOUNTER_ID_CONCEPT) ?? "",
    healthWorker: screening.audit?.["Created by"] ?? "",
    modelResult: readModelResult(obs),
    modelStatus: readModelStatus(obs),
    modelVersion: readModelVersion(obs),
    modelRunTime: readModelRunTime(obs),
    reviewCategory: readReviewCategory(obs),
    workerOpinion: screening.workerOpinion,
  };
}

// Pairing scope: a standalone review pairs with the subject's standalone
// screenings, a program review with the screenings of its own enrolment — the
// same scope loadReview and the mobile rules use. Without it an unstamped
// program review could take a subject's older standalone screening.
export function groupBySubjectAndEnrolment(encounters: EncounterApiResponse[]): Record<string, EncounterApiResponse[]> {
  const byScope: Record<string, EncounterApiResponse[]> = {};
  for (const e of encounters) (byScope[`${e["Subject ID"]}|${e["Enrolment ID"] ?? ""}`] ??= []).push(e);
  return byScope;
}

/**
 * Pair each of a subject's review encounters to the specific Oral Screening it
 * covers. A stamped review (`Reviewed Oral Screening` = the screening's UUID)
 * is authoritative and freezes that pairing; unstamped reviews (legacy +
 * still-pending) fall back to created-order index pairing against the
 * screenings not already claimed by a stamp. Returns reviewUuid -> screening.
 * Callers go through screeningsByReview, which re-pairs a booked review with
 * the screening that booked it.
 */
export function pairReviewsToScreenings(
  reviews: EncounterApiResponse[],
  screenings: EncounterApiResponse[],
): Map<string, EncounterApiResponse> {
  const completed = screenings
    .filter(isCompleted)
    .sort((a, b) => createdAtKey(a).localeCompare(createdAtKey(b)));
  const byUuid = new Map(completed.map((s) => [s.ID, s]));
  const result = new Map<string, EncounterApiResponse>();
  const claimed = new Set<string>();
  const active = reviews.filter((r) => !r.Voided);
  // 1) stamped reviews claim their exact screening
  for (const r of active) {
    const stamp = readObs<string>(r.observations ?? {}, REVIEWED_ORAL_SCREENING_CONCEPT);
    if (stamp && byUuid.has(stamp)) {
      result.set(r.ID, byUuid.get(stamp)!);
      claimed.add(stamp);
    }
  }
  // 2) unstamped reviews pair with the remaining screenings, oldest-first
  const unstamped = active
    .filter((r) => !result.has(r.ID))
    .sort((a, b) => createdAtKey(a).localeCompare(createdAtKey(b)));
  const unclaimed = completed.filter((s) => !claimed.has(s.ID));
  unstamped.forEach((r, i) => {
    const screening = unclaimed[i] ?? completed[completed.length - 1];
    if (screening) result.set(r.ID, screening);
  });
  return result;
}

// A review created from a screening's page (tanuh-webapp#5) carries this External ID, never the bare screening UUID:
// encounter reads match uuid OR legacy id, so the bare UUID would make the screening's own reads hit two rows.
export const REVIEW_EXTERNAL_ID_PREFIX = "review-";

function scopeOf(e: EncounterApiResponse): string {
  return `${e["Subject ID"]}|${e["Enrolment ID"] ?? ""}`;
}

/**
 * The screening a booked (scheduled) review was booked for: the newest completed screening in the same patient and
 * enrolment whose server "Created at" is no later than the review's plus 60 seconds. The phone books the review in
 * the screening's own save and both reach the server in one sync. A stamp, if present, decides.
 */
export function pairBookedReviewToScreening(
  review: EncounterApiResponse,
  screenings: EncounterApiResponse[],
): EncounterApiResponse | undefined {
  const stamp = readObs<string>(review.observations ?? {}, REVIEWED_ORAL_SCREENING_CONCEPT);
  if (stamp) {
    const stamped = screenings.find((s) => s.ID === stamp && isCompleted(s));
    if (stamped) return stamped;
  }
  const limit = Date.parse(review.audit?.["Created at"] ?? "") + 60_000;
  if (Number.isNaN(limit)) return undefined;
  let best: EncounterApiResponse | undefined;
  let bestAt = -Infinity;
  for (const s of screenings) {
    if (scopeOf(s) !== scopeOf(review) || !isCompleted(s)) continue;
    const created = Date.parse(s.audit?.["Created at"] ?? "");
    if (Number.isNaN(created) || created > limit || created <= bestAt) continue;
    best = s;
    bestAt = created;
  }
  return best;
}

/**
 * The screening each review covers, by one rule wherever a review is shown: the list, the case page and the review
 * page (tanuh-webapp#5 review). A booked review takes the screening that booked it; a completed one keeps its stamp
 * or, unstamped, the created-order pairing. The review page used the created-order pairing for booked reviews too, so
 * a patient's earlier, unreferred screening took the review a later referral booked, and the submit stamped it.
 */
export function screeningsByReview(
  reviews: EncounterApiResponse[],
  screenings: EncounterApiResponse[],
): Map<string, EncounterApiResponse> {
  const paired = pairReviewsToScreenings(reviews, screenings);
  for (const review of reviews) {
    if (!isScheduled(review)) continue;
    const booked = pairBookedReviewToScreening(review, screenings);
    if (booked) paired.set(review.ID, booked);
  }
  return paired;
}

// The review a clinician recorded for this screening: a live completed review stamped with it, or created from its
// page.
export function findScreeningReview(
  screening: EncounterApiResponse,
  reviews: EncounterApiResponse[],
): EncounterApiResponse | undefined {
  return reviews.find(
    (r) =>
      isCompleted(r) &&
      (readObs<string>(r.observations ?? {}, REVIEWED_ORAL_SCREENING_CONCEPT) === screening.ID ||
        r["External ID"] === REVIEW_EXTERNAL_ID_PREFIX + screening.ID),
  );
}

export function isScreeningReviewed(screening: EncounterApiResponse, reviews: EncounterApiResponse[]): boolean {
  return findScreeningReview(screening, reviews) !== undefined;
}

/**
 * reviewUuid -> the screening info its row should show. Built from two cached
 * org-wide sweeps (reviews with obs for the stamp, screenings for Case IDs), so
 * each of a subject's reviews shows its OWN screening's Case ID instead of all
 * collapsing onto the subject's latest screening.
 */
export async function getReviewScreeningPairing(
  reviewEncounterType: string,
  screeningEncounterType: string,
): Promise<Record<string, LatestScreeningInfo>> {
  const [reviewsAll, screeningsAll] = await Promise.all([
    getCachedEncounters(reviewEncounterType),
    getCachedEncounters(screeningEncounterType),
  ]);
  const reviewsByScope = groupBySubjectAndEnrolment(reviewsAll.filter((r) => !r.Voided));
  const screeningsByScope = groupBySubjectAndEnrolment(screeningsAll);
  const pairing: Record<string, LatestScreeningInfo> = {};
  for (const [scope, reviews] of Object.entries(reviewsByScope)) {
    const paired = screeningsByReview(reviews, screeningsByScope[scope] ?? []);
    for (const [reviewUuid, screening] of paired) pairing[reviewUuid] = toScreeningInfo(screening);
  }
  return pairing;
}

/**
 * Latest completed screening per subject — the fallback label for a review row
 * whose pairing can't be resolved (e.g. a review beyond the sweep cap).
 */
export async function getLatestScreeningInfoBySubject(
  encounterType: string,
): Promise<Record<string, LatestScreeningInfo>> {
  const all = await getCachedEncounters(encounterType);
  const latest: Record<string, EncounterApiResponse> = {};
  for (const encounter of all) {
    if (!isCompleted(encounter)) continue;
    const subjectId = encounter["Subject ID"];
    const current = latest[subjectId];
    if (
      !current ||
      (encounter["Encounter date time"] || "").localeCompare(current["Encounter date time"] || "") > 0
    ) {
      latest[subjectId] = encounter;
    }
  }
  return Object.fromEntries(
    Object.entries(latest).map(([subjectId, encounter]) => [subjectId, toScreeningInfo(encounter)]),
  );
}
