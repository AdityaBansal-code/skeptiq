# Skeptiq

**AI-assisted market validation with simulated customer panels.**

Skeptiq helps founders test assumptions about a business idea before building it. Enter an idea, choose an audience and simulation depth, and a background worker creates a fictional customer panel. Each run produces a report with objections, adoption ranges, pricing signals, dialogue excerpts and a suggested experiment to run with real customers.

**[Live application](https://skeptiq.vercel.app/)** · **[Explore a sample report (no account required)](https://skeptiq.vercel.app/sample-report)**

> [!IMPORTANT]
> The panel is AI-generated. Its quotes, adoption ranges and pricing estimates can help decide what to test next, but they are not real customer feedback or proof of product-market fit.

## Quick walkthrough

1. Open the [sample report](https://skeptiq.vercel.app/sample-report) to see a hand-authored fictional example without signing in or using inference credits.
2. Sign in with your own account and create a small fictional simulation: 3 personas, Quick depth. Follow the live stage progress and panel dialogue.
3. Inspect the completed report, export the evidence as Markdown or JSON, or ask a follow-up question. Enable a public link only if you intend to share the report.

## Features

- Segmentation mode groups contrasting opinions; consensus mode explores agreement and disagreement.
- Follow each of the six stages, personas and dialogue live, with polling as a fallback to Supabase Realtime.
- Review reports with objections, conditional adoption ranges, price sensitivity and dialogue excerpts.
- Branch a completed simulation to test a revised idea with the same panel, or ask a persona follow-up questions.
- Browse the simulation archive, inspect personas, export Markdown or JSON, and optionally create a revocable public report link.

## Architecture

The Next.js web app and the long-running TypeScript worker live in the same pnpm monorepo. PostgreSQL stores application data and serves as the durable job queue, so no separate queue service is needed.

```mermaid
flowchart LR
    B["Browser"] --> W["Next.js web · Vercel"]
    B <-->|Auth and Realtime| S["Supabase Auth and Realtime"]
    W -->|Owner-checked actions and API| D[("Supabase PostgreSQL")]
    S <-->|RLS-scoped data| D
    D <-->|Claim, heartbeat, stage writes| K["Node.js worker · Render"]
    W -->|Authenticated follow-up Q&A| K
    K -->|Structured generation| G["Groq"]
    K -.->|Optional fallback| O["OpenRouter free routes"]
    K -->|Local 384D vectors and k-means| E["CPU embedding model"]
```

### Six-stage simulation pipeline

```mermaid
flowchart TD
    I["Idea, audience and configuration"] --> A["1 · Market reconnaissance"]
    A --> B["2 · Generate or clone personas"]
    B --> C["3 · Independent reactions and price questions"]
    C --> D["4 · Embeddings and opinion clustering"]
    D --> E["5 · Adversarial cross-talk"]
    E --> F["6 · Structured synthesis"]
    F --> R["Report, validation plan, export and follow-up"]
```

The worker uses public search context where available, validates structured model output with shared Zod contracts, and embeds independent reactions with a pinned quantized MiniLM model (384-dimensional normalized vectors). K-means identifies opinion groups; silhouette scoring can select a suitable cluster count. Synthetic pricing signals use a four-point Van Westendorp-style calculation. Report excerpts come from the simulated dialogue, not actual customer interviews.

| Simulation control | Options |
| --- | --- |
| Mode | Segmentation or consensus |
| Panel | 3–30 fictional personas (default 6) |
| Depth | Quick: 5 dialogue turns; standard: 12; exhaustive: 24 |
| Audience | General consumers, B2B SaaS, Gen Z/creators, SMBs, developers or healthcare |
| Clustering | Automatic selection; the shared configuration supports a requested 2–6 segments |
| Seed | Optional seed for supported inference steps; not a guarantee of identical provider output |
| Pivot | Branch an owned, completed report and reuse its persona cohort |

## Engineering decisions

| Challenge | Implementation |
| --- | --- |
| Concurrent queue claims | PostgreSQL `FOR UPDATE SKIP LOCKED` assigns a unique lease. Artifact writes validate the lease under a transaction row lock, fencing stale or cancelled workers. |
| Worker interruption | Heartbeats and a stale-job reaper detect interrupted work. Transient stage failures retry after cleanup; crash recovery restarts from stage one, not from a checkpoint. |
| Demo admission limits | The atomic job RPC permits at most **2 active/queued simulations per account**, **3 accepted attempts per account** and **10 total attempts across the demo per UTC day**. |
| Data isolation | Supabase Auth and owner-scoped RLS guard browser access. Privileged web/worker queries explicitly check ownership; ordinary client roles cannot insert jobs or execute the admission RPC. |
| Report privacy | New reports are private by default. Explicit public sharing uses an exact revocable token checked server-side; it does not grant broad anonymous table reads. |
| Follow-up reliability | A server-only shared secret protects worker chat and metrics. Request reservations enforce idempotency and a 30-questions-per-hour per-account limit. |
| External callbacks | Optional completion emails and signed webhooks; webhook delivery validates public HTTPS destinations, restricts ports, rejects redirects and blocks private/reserved IP ranges. |

Admission counters are stored in a database ledger separate from jobs. Failed, cancelled or deleted accepted runs still count; rejected requests do not. Crash recovery or a queued run crossing UTC midnight uses another slot. The daily limit resets at 00:00 UTC. This is an admission cap, not a hard token or billing cap; provider retries, panel sizes, dialogue depth and Q&A still affect consumption.

## Verified results

The results below come from local regression tests and small production smoke tests. They do not establish sustained load capacity or exhaustive security coverage.

| Check | Evidence |
| --- | --- |
| Automated tests | **35/35 passed, 0 skipped** with an isolated PostgreSQL database, mocked/disabled external inference and the pinned local model. Tests cover quota races, owner isolation, leases, chat idempotency, webhook address guards, report contracts and analysis correctness. |
| Build | Clean frozen-lockfile production builds on Windows and Linux (Node 22), including all 13 static pages. Workspace TypeScript checks pass. |
| Embedding upgrade | 30 multilingual synthetic fixtures preserved all token IDs; minimum same-input cosine similarity 0.99664, top-1 match 30/30, fixed clustering partitions 16/16. This is compatibility evidence, not bitwise equality. |
| Hosted smoke test | Two fictional three-person, five-turn production runs completed all six stages. The later run recorded 14,918 model tokens, eight dialogue references and three roster entries. Markdown and JSON exports parsed successfully. |
| Hosted access checks | A live follow-up answer was saved, sharing and revocation worked, and a second test account could not read the first account's private run. Anonymous chat, export and queue requests returned 401. |
| Responsive review | Public home, sample and login tested at 1365px, 390px and 320px without horizontal overflow; mobile tab labels and authenticated/anonymous sample navigation verified locally. |
| Dependency audit | The latest recorded upgrade audit found zero known production advisories at the time of checking; dependencies and advisory databases change. Re-run the audit before release. |

Production smoke tests used fictional ideas and owned test accounts. See [DEPLOYMENT.md](./DEPLOYMENT.md) for deployment and test details.

## Technology stack

| Area | Technology |
| --- | --- |
| Web | Next.js 15 App Router, React 19, TypeScript, Tailwind CSS 4 |
| API and worker | Next.js server actions and route handlers, long-running Node.js/TypeScript process |
| Data and auth | Supabase PostgreSQL, Auth, Realtime and RLS |
| AI | Groq with optional OpenRouter fallback; local @huggingface/transformers, ONNX Runtime and ml-kmeans |
| Contracts | Zod, shared TypeScript schemas |
| Infrastructure | pnpm monorepo, Vercel, Render Docker worker |

```text
apps/
  web/        App Router UI, auth, API routes, exports and live updates
  worker/     Queue claims, six-stage pipeline, health, chat and notifications
packages/
  shared/     Shared configuration, statuses, persona and report contracts
supabase/
  migrations/ PostgreSQL schema, RLS, Realtime, job RPCs and quota ledger
```

## Run locally

### 1. Install

Use Node.js 22 (the worker container's runtime) and pnpm 11.5.1 through Corepack.

```bash
corepack enable
pnpm install --frozen-lockfile
```

### 2. Set up a development database

Create a separate Supabase development project or compatible local stack. Apply all six migrations in timestamp order. Never link or reset an existing shared or production database for local testing.

```bash
npx supabase link --project-ref YOUR_DEV_PROJECT_REF
npx supabase db push
```

For a fresh disposable local Supabase stack, `npx supabase db reset` applies the tracked migrations. Review its destructive effects before using it.

### 3. Set environment variables

Copy the tracked example files; keep real credentials in ignored environment files or a deployment secret store.

```bash
cp apps/web/.env.example apps/web/.env.local
cp apps/worker/.env.example apps/worker/.env
```

| Web variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Development project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public anonymous key |
| `DATABASE_URL` | Privileged server-side PostgreSQL connection |
| `WORKER_HEALTH_URL` | Worker base URL, e.g. `http://localhost:3001` |
| `WORKER_SHARED_SECRET` | Same high-entropy server-only value as the worker, at least 32 characters |

`WORKER_URL` and `NEXT_PUBLIC_WORKER_URL` are accepted aliases. The web app does not need provider API keys. Configure the local and deployed `/auth/confirm` callback URLs in Supabase Authentication.

| Worker variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Same development database; use the session pooler (port 5432) if direct IPv6 is unavailable |
| `GROQ_API_KEY` | Primary inference provider |
| `OPENROUTER_API_KEY` | Optional fallback provider |
| `WORKER_SHARED_SECRET` | Same high-entropy server-only value as the web, at least 32 characters |
| `WEBHOOK_SIGNING_SECRET` | Optional server-only HMAC key, at least 32 characters |
| `SKEPTIQ_EMBEDDING_MODEL_DIR` | Optional provisioned directory for pinned model artifacts |
| `WORKER_POLL_INTERVAL_MS`, `LOG_LEVEL` | Optional queue polling (default 2000ms) and logging (default info) |
| `WORKER_PORT` or `PORT` | Health server port (default 3001) |
| `RESEND_API_KEY`, `EMAIL_FROM`, `NEXT_PUBLIC_SITE_URL` | Optional completion email configuration |
| `TEST_USER_ID` | Development-only account for the manual enqueue helper |

The worker loads `.env.local` after `.env` if present. Verify overrides before starting any local worker. Never publish database credentials, API keys or shared secrets as `NEXT_PUBLIC_*` values.

### 4. Start the web and worker

In separate terminals at the repository root:

```bash
pnpm dev:web
pnpm dev:worker
```

Web: `http://localhost:3000` · Worker liveness: `http://localhost:3001/health`.

Sign in with a development test account and choose **Quick**, **3 personas** for a small real run, or open the sample report without invoking model providers. The terminal helper also uses the same admission RPC:

```bash
pnpm --filter worker enqueue "A fictional bicycle repair pickup service for busy renters" --panel 3
```

Only use the helper against a development database and an owned test account.

## Testing and deployment

```bash
pnpm test
pnpm typecheck
pnpm build
pnpm audit --prod
```

Tests use Node's test runner through tsx. The database integration suite deliberately skips unless its exact isolated loopback database configuration is supplied (see [integration test guard](./apps/worker/src/claim-authorization.integration.test.ts)); model parity also requires the pinned local model directory. Default test runs may have skips, so inspect the counts. The test suite disables or mocks external inference, and the full verified run used a disposable Postgres database. Never point integration tests at production.

The public sample works without the worker. The worker's `GET /health` deliberately reveals no private job identifier. Worker `GET /metrics` and `POST /chat` require the server-only secret. Use the [deployment runbook](./DEPLOYMENT.md) for migrations, Vercel/Render settings, verification and recovery. Old worker builds that execute runtime DDL are not safe rollback targets after hardening.

## Known limitations

- Synthetic panels do not replace real customer interviews, experiments or measured demand. Search results and model output can be incomplete or inaccurate.
- Provider model availability, free-tier quotas and hosting cold starts can change. Daily job admissions are capped, but tokens and billing still need provider-side limits. Q&A has a per-account hourly limit, not a global daily limit.
- Interrupted runs restart from the first stage; duplicate provider work is possible. The sample report is static and consumes no inference.
- Seeded generation is not deterministic across all inference providers. Embedding upgrades preserve tested compatibility, not exact equality.
- ESLint scripts are placeholders; production smoke tests are limited in scope, and sustained load or hosting memory ceilings have not been established under representative traffic.
- No open-source license has been added; the repository is not automatically licensed for reuse.
