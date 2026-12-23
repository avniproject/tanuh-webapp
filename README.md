# tanuh-webapp

The Tanuh webapp has two sections, and a signed-in user sees the ones their Avni user groups
allow:

- **Clinician Review** (`/oral-cancer-screening/pending`, `/completed`, `/review/:uuid`, `/case/:uuid`;
  the bare `/pending`, `/review/:uuid` and so on still lead there), for the **Oral Cancer Clinician** group
  (named **Physician** before its rename; either name opens the module):
  lists oral screenings waiting for review and writes the clinician's verdict back to Avni.
  It sits on top of Avni Web APIs.
- **Data Quality** (`/data-quality/*`), for the **Programme Manager** group: the health check,
  workers and quality dimensions screens, read from the data quality service (DQS).

A user in both groups lands on the reviews and switches with the header's buttons; a user in
neither sees a Not authorised page.

## Stack

React 18 + TypeScript + Material UI v7 + Vite. Auth reuses the IDP pattern from `avni-webapp` (Cognito + Keycloak via `/idp-details`).

## Run

```bash
cp .env.example .env
# edit VITE_AVNI_API_BASE_URL to point at the target Avni server
npm install
npm run dev
```

## Build

```bash
npm run build
# dist/ is a static bundle, serve at any path under the Avni origin
```

## Test

```bash
npm run typecheck && npm run lint && npm test
```

A date in a test's comment is the day a fault was found while testing, on test cases.

## Configuration

| Env var | Description |
|---|---|
| `VITE_AVNI_API_BASE_URL` | Origin of the Avni server (e.g. `https://staging.avniproject.org`). |
| `VITE_AVNI_PROXY_TARGET` | Dev only: the Avni server the dev server forwards API calls to. |
| `VITE_DQS_API_BASE_URL` | Where the Data Quality screens call DQS; `/dqs` when unset. |
| `VITE_DQS_PROXY_TARGET` | Dev only: the DQS the dev server forwards `/dqs` to. |
| `VITE_DQS_TENANT` | The DQS tenant the Data Quality screens read, e.g. `samvit`. |

`.env.example` explains each one, including how `/dqs` is served in production.

## Avni-side prerequisites

The Tanuh org instance must have:
- Subject type, "Patient Registration" form, "Oral Screening" encounter type, "Clinician Review Form" encounter type — present in the `Tanuh_UAT` impl bundle.
- A visit-schedule rule on the Oral Screening encounter that schedules a "Clinician Review Form" encounter on completion.
- An "Oral Cancer Clinician" user group (named "Physician" before its rename; the app accepts either) with privileges on the Clinician Review Form encounter type.
- Each oral clinician assigned the catchment locations they review.
- Optional: the same encounter types recorded inside a program (Tanuh Staging's NCD program, PE-83). The app reads program visits through the stock `/api/programEncounters` API alongside the standalone ones, completes a program review on `/api/programEncounter/{id}`, and schedules its High Risk Referral / Referral Slip in the review's own enrolment on `/web/programEncounters` (the external API cannot name a planned visit — PE-125). The Physician group then needs program-scoped ViewVisit on the review and screening types. Program list rows are assembled in the browser (one subject request per patient), which suits a small org; at scale `/api/impl/encountersWithLocation` should return program visits too.
- A "Programme Manager" user group for the users who see the Data Quality screens.

## DQS-side prerequisites

The Data Quality screens send the signed-in user's Avni ID token to DQS, which accepts only
the users its tenant authentication file lists. Each programme manager has to be added there,
and the host serving this app has to forward `/dqs` to DQS (or `VITE_DQS_API_BASE_URL` has
to name DQS's address, with DQS allowing this app's origin).

## Releases & promotion (staging → UAT → prod)

Each Tanuh org on Avni's prod server has a site of its own. Changes move staging → UAT → prod.
Branching and releases follow Avni's model, one `X.Y` branch per minor release with fixes merged
forward. See [`RELEASE_WORKFLOW.md`](RELEASE_WORKFLOW.md).

| Site | Org | Serves | Runs on | Deploy |
|---|---|---|---|---|
| `https://staging-tanuh.avniproject.org` | Tanuh staging | any ref you name | DQS instance, Tanuh staging account | run the `deploy` workflow with `site=staging` and the ref, or `make deploy-staging REF=<ref>` |
| `https://uat-tanuh.avniproject.org` | Tanuh UAT | head of the open minor branch | DQS instance, Tanuh staging account | automatic on every push to the open minor branch; `make deploy-uat` |
| `https://tanuh.avniproject.org` | Tanuh prod | a **release tag**, never a branch head | Tanuh reporting node, Avni account (`avni-infra`) | `EXTRA_ARGS='-e tanuh_webapp_git_ref=vX.Y.Z' make tanuh-webapp-prod` in `avni-infra/configure`, only on sign-off |

**Staging and UAT** run on the data quality service's instance in the Tanuh staging AWS account,
served by its Caddy, beside DQS's tenants for the same two orgs (`samvit-staging` and
`samvit-uat`). `deploy/deploy.sh` builds the ref's committed tree with the site's DQS tenant,
uploads it, and installs it on the instance through SSM; `deploy/site.caddy` is the site's Caddy
configuration and `deploy/install-site.sh` what runs on the instance. Each site forwards Avni's
routes to Avni's prod server and `/dqs/` to its own DQS tenant.

GitHub Actions runs `deploy/deploy.sh` (`.github/workflows/deploy.yml`): every push to the open
minor branch (`UAT_REF` in `deploy/deploy.sh`) is checked and deployed to UAT, and the workflow
can be run by hand, from the Actions tab or with
`gh workflow run deploy.yml --ref <a branch that has deploy/> -f site=staging -f ref=<ref>`, to deploy any ref to staging or UAT.
It signs in as the `tanuh-webapp-deploy` role, which `tanuh-samanvay-infra` creates and which
trusts only this repository's `staging` and `uat` environments.

Run from a laptop, the script needs the `tanuh-staging`
AWS profile (`tanuh-samanvay-infra/docs/access/README.md`), `jq`, and the Node version in
`.nvmrc`; the DQS bundle must already run on the instance (`data-quality-service`,
`deploy/aws/README.md`). The deploy and the instance's tooling come from the checkout you run
it in, the app from the ref you name.

**Prod** stays on the Tanuh reporting node until it moves to the Tanuh prod account.

Validate with an account of the site's org. Every site proxies the *same* prod Avni, so the only
data boundary is your org, and a prod-org login would show prod data.

Which version runs where today, and what is pending, is tracked in the org repo:
`avniproject/tanuh-implementation` → `docs/physician-webapp.md`.
