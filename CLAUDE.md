# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Development Commands

```bash
# Setup
cp .env.example .env
# Edit VITE_AVNI_API_BASE_URL to point at the target Avni server
npm install

# Development
npm run dev          # Vite dev server on port 3010 (proxies API calls upstream)
npm run build        # tsc -b && vite build → static bundle in dist/
npm run preview      # Preview the production build
npm run lint         # ESLint, zero-warnings policy (--max-warnings 0)
npm run typecheck    # tsc -b --noEmit
```

`npm test` runs the unit suite (Vitest, pinned to 2.x — 5.x requires Vite 6+). It covers the pure review logic in `src/forms/reviewPhotos.ts` only; there is no component or browser-level testing. So `lint` + `typecheck` + `test` together still do not tell you the screen renders correctly — exercise the flow in the browser as well.

## Release Workflow

See `RELEASE_WORKFLOW.md`: Avni's release-branch model, as in avni-webapp. One `X.Y` branch per minor release (`1.12` = prod line, `1.13` = UAT line); patches are committed and tagged `vX.Y.Z` on their branch, then merged forward into newer release branches and `main`. No `develop`, no hotfix branches.

## Deployment

Staging and UAT sites run on the data quality service's instance in the Tanuh staging AWS account, deployed with `deploy/deploy.sh`, which `.github/workflows/deploy.yml` runs on every push to the open minor branch (UAT) and on demand (staging, or UAT from another ref), and which also runs from a laptop (`make deploy-staging REF=…`, `make deploy-uat`); prod still runs from `avni-infra`. See the README's "Releases & promotion".

## What this app is

A React 18 + TypeScript + Material UI v7 (Vite) webapp with two sections: **clinician/physician review** of oral-cancer screenings, for the Avni "Oral Cancer Clinician" user group (named "Physician" before its rename; `src/auth/programmes.ts` accepts either), and the **Data Quality** screens, for the "Programme Manager" group (see "Data Quality screens" below). It holds no database. The review section is a thin CRUD client over **Avni Web APIs**: a worker completes an "Oral Screening" encounter on mobile; an Avni visit-schedule rule then schedules a review encounter; this app lists those pending reviews, shows the screening data + photos, and writes the clinician's verdict back as observations on the review encounter.

## Architecture — the big picture

### Everything is Avni observations keyed by concept *name*
The Avni external API serializes an encounter's/subject's `observations` as a flat object keyed by the concept's **display name**, not its UUID (see the comment atop `src/api/types.ts`). So call sites read values by name. `src/constants/tanuhConcepts.ts` is the single source of truth mirroring the `Tanuh_UAT` bundle: it holds `{ name, uuid }` for every concept, plus `legacyNames` on concepts that were renamed server-side (e.g. ASHA→Health Worker, "Any image suspicious?"→"Suspicious / Non-suspicious"). Use `readObs(obs, ref)` — it reads by primary name and falls back through `legacyNames` — so both new and pre-2.0 encounters parse. UUIDs are only needed for endpoints that take one (e.g. `/web/concept/{uuid}`).

### The review submit flow
`src/forms/ReviewForm.tsx` is the core. It loads the review encounter, its subject, and the Oral Screening that review covers (`loadReview`). The pairing is `screeningsByReview` in `src/api/encounters.ts`, the same rule the list and the case page use: a booked review takes the screening that booked it, a completed one its "Reviewed Oral Screening" stamp. Submitting **transitions the already-scheduled review encounter** via `PUT /api/encounter/{uuid}` (see `submitEncounter` in `src/api/encounters.ts`) — it does not create a new one, so the same row is completed rather than duplicated. The PUT overwrites the schedule window with whatever is sent, null included, so the submit sends the review's own `Earliest scheduled date` / `Max scheduled date` back.

A server NPE workaround lives in `src/api/encounters.ts` and must be preserved: every `/api/*` write sends `cancelObservations: {}` because avni-server unconditionally dereferences it and 500s on null. The `/web/*` schedule request likewise always sends `observations: []`.

### Diagnosis is auto-derived, not free-picked
`src/forms/diagnosisMapping.ts` encodes the clinical decision table: a chosen **Provisional diagnosis** (and, for "Non-homogeneous leukoplakia", a dependent **sub-type**) deterministically derives **Classification** (Suspicious/Non-Suspicious), **Risk band**, and **Recommended action** — all shown read-only. Separately, Classification is *also* computed from the per-photo verdicts and used to filter which diagnoses are offered. The string literals in this file are exact answer-concept names from the bundle; casing drift silently breaks the mapping — do not "tidy" them.

A **High Risk** diagnosis additionally schedules a "High Risk Referral" and a "Referral Slip" visit for the field worker (`ensureHighRiskFollowUp`, `ensureReferralSlip`), each guarded against duplicates. They are created on the web save endpoints avni-webapp uses — `POST /web/encounters`, or `/web/programEncounters` inside an enrolment (`buildScheduledVisitRequest` in `src/api/scheduledVisit.ts`) — not on `/api/encounter`: the external API has no `name` field, and a nameless planned visit shows as `[missing "en::::" translation]` on the mobile New Visit screen (PE-125). The web save answers 200 with `success: false` on a refusal (e.g. subject outside the physician's catchment), so `scheduleEncounter` checks the flag.

### Photos: two capture models + two special paths
Oral Screening photos arrive in one of two repeatable QuestionGroups (`ORAL_IMAGE_GROUP` or `ORAL_SCREENING_GROUP`, chosen by the "Do you see any lesions?" branch), each an array of `{ "Oral Image": <url>, … }`. `collectPhotos` normalises both into slots 1..N — **uncapped**, because an encounter carries as many photos as were taken (the 14 protocol sites, plus any beyond them) and every one must reach the physician. It falls back to the legacy flat `Photo N (image)` keys, which the bundle does bound at 8. That logic, along with `deriveClassification` and `prefillFromCompleted`, lives in `src/forms/reviewPhotos.ts` rather than in `ReviewForm.tsx` — Fast Refresh requires a component file to export only components, and keeping it separate makes it testable without rendering. Two paths bypass the normal photo-review UI:
- **Legacy flat-layout screenings** (`isLegacyOralScreening`) are shown read-only with a warning — not reviewable.
- **Limited mouth opening** (`Able to Open Mouth? === "No"`) **with no photo** (`isLimitedMouthAutoReview`): the whole Diagnosis section is pre-populated with the fixed `LIMITED_MOUTH_REVIEW` values and the clinician only writes Notes. Since PE-126 the worker may take photos on that path (optional); a limited-mouth screening with photos is an ordinary photo review, and the Oral Visual Exam card still shows for every limited-mouth case.

Verdicts are written back into the review's own repeatable `Images` QuestionGroup (`REVIEW_IMAGE_GROUP`), one row per photo carrying the copied media URL so the mobile dashboard can render thumbnails.

### Media URLs are S3-presigned and expire
`src/api/media.ts`: photo observations hold either a bare filename (still uploading — `isPendingMediaUpload`) or a full S3 URL that must be signed via `/media/signedUrl`. Signed URLs are cached with a 10-minute TTL (shorter than S3's ~15–60 min expiry); `MediaImg`'s `onError` evicts and re-signs to recover from mid-window expiry (CPG-2163).

### Auth
Multi-provider (Cognito + Keycloak) selected at runtime from `GET /idp-details` via `createIdpClient` (`src/auth/IdpFactory.ts`). `AuthProvider` orchestrates the load→restore-session→`/me` flow with cancellation guards; a shared axios instance (`src/auth/httpClient.ts`) attaches the auth header through a request interceptor bound via `bindIdp`. Routes are gated in `App.tsx` by the user groups `/me` returns (`src/auth/roles.ts`): only users in the **"Physician"** group get the review routes, only users in the **"Programme Manager"** group get the Data Quality routes, and a user in neither gets `NotAuthorized`. `/` and unknown paths go to the reviews for a physician and to the Data Quality health check otherwise.

### Server-side extension endpoints
The list view relies on custom `/api/impl/*` endpoints (`src/api/impl.ts`): `catchmentLocations` (cached per session) and `encountersWithLocation`, which joins encounters to subject location and supports a linked-observation filter (used to filter pending reviews by referral facility). They are stock avni-server endpoints since v16.14.0 (`CustomImplController`), built for this app.

### Data Quality screens (`src/dataQuality/`)
A second section, at `/data-quality/*`, for programme managers: Health Check, Workers, Quality Dimensions, Map and How to read this, built from the dqs-demo design. Only users in the Avni **"Programme Manager"** user group reach it (`isProgrammeManager` in `src/auth/roles.ts`); a user in both groups sees both sections, with links in the header. It reads the **data quality service (DQS)**, not Avni: `src/dataQuality/api/client.ts` calls DQS's dashboard routes under `VITE_DQS_API_BASE_URL` (default `/dqs`, which the dev server proxies to `VITE_DQS_PROXY_TARGET`) and sends the signed-in user's token as `Authorization: Bearer` (`IdpClient.getToken`). DQS decides who may read: it accepts only the users its tenant authentication file lists, and a refusal is shown as a warning in the section. The screens compute no score — every score, rule title and threshold comes from DQS; they only count, sort and format. Its colours are the design's (`src/dataQuality/tokens.ts`), applied in `sx` props rather than in the app theme. The maps draw DQS's `map` route (taluk and village outlines) as SVG, projected in `src/dataQuality/geo.ts`; the Health Check's Map View marks each taluk's band, and the Map tab shades each village by its screenings (`src/dataQuality/villages.ts`).

## Conventions & gotchas
- Path alias `@/` → `src/`.
- Dev proxy forwards a fixed prefix list (`/api`, `/me`, `/web`, `/media`, `/idp-details`, `/cognito-details`) to `VITE_AVNI_PROXY_TARGET` (falls back to `VITE_AVNI_API_BASE_URL`); add new upstream prefixes to `vite.config.ts`. `/dqs` is proxied separately, to `VITE_DQS_PROXY_TARGET`, with the prefix stripped.
- In-progress review form state is persisted to `sessionStorage` per encounter UUID (survives refresh/HMR), cleared on successful submit.
- The review UI is deliberately **name-blind** — patient name is never shown; cases are titled by external/Case ID.
- Concept answer lists are fetched from `/web/concept/{uuid}` and cached (`src/api/concepts.ts`), filtering voided answers.

## Avni-side prerequisites
The Tanuh org instance must have (from the `Tanuh_UAT` bundle): the Person subject type, "Oral Screening" and "Clinician Review Form" encounter types, "Patient Registration" form; a visit-schedule rule that schedules a review encounter when an Oral Screening completes; a "Physician" user group with privileges on the review encounter type; and each physician assigned the catchments they review; and a "Programme Manager" user group for the Data Quality screens. The "High Risk Referral" and "Referral Slip" encounter types must also exist, and the server must be v16.14.0+ for `/api/impl/*`.

The same encounter types may instead be recorded **inside a program** (Tanuh Staging's NCD program, PE-83). `src/api/encounters.ts` reads both sources (`listProgramEncounters`, `getEncounter` falls back to `/api/programEncounter/{id}` on a 404, `listVisitsFor` scopes a program review to its enrolment), keeps the program stream in its own IndexedDB key, completes a program review on `PUT /api/programEncounter/{id}` (no `"Subject ID"`), and schedules its follow-ups in the same enrolment on `POST /web/programEncounters` (`programEnrolmentUUID`). `src/api/programList.ts` builds the list tabs' rows for program reviews, because `/api/impl/encountersWithLocation` returns standalone encounters only. `/api/programEncounters` silently drops an encounterType or programEnrolmentId it cannot resolve and returns org-wide rows — every result is re-filtered client-side; keep that.
