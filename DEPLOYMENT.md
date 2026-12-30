# Production rollout and verification

This runbook covers deployment and recovery. The portfolio release is live at [skeptiq.vercel.app](https://skeptiq.vercel.app/) with a Render worker and personal Supabase database. Small production smoke tests passed. Follow the migration, permission, cost and recovery checks before future releases; never deploy this release to the former shared Supabase project.

## Hosting settings (verify against the current dashboards)

| Service | Configuration |
| --- | --- |
| Web (Vercel / Next.js host) | Monorepo install from repository root; project root `apps/web`, Next.js framework, `pnpm --filter web build` from repo root (or `pnpm build` in web directory). Include shared workspace source. |
| Worker (Render or equivalent) | Persistent web service; Docker runtime; repository root build context, Dockerfile `apps/worker/Dockerfile`; health check `/health`. If using a native Node service instead, build from repo root with `pnpm install --frozen-lockfile --filter worker...` and start `pnpm --filter worker start`. Use host-supplied `PORT`; do not set a conflicting `WORKER_PORT`. |
| Database/Auth/Realtime | Same Supabase environment for web and worker. Session-pooler connection (port 5432) if direct IPv6 is unavailable. Preserve query ownership controls, RLS and Realtime. |
| Public example | `/sample-report` is static, uses no private database data and needs neither a login nor paid inference. Start here when sharing the portfolio. |

Public endpoints: [web application](https://skeptiq.vercel.app/) and [worker](https://skeptiq.onrender.com). Verify the intended deployed revision and branch/root settings in the hosting consoles after permission is granted. A reachable public page alone is not proof that the latest local source is deployed.

## Environment names

Set secrets in each host's secret manager. Never put database credentials, provider API keys or either shared secret in client code, screenshots, logs, or `NEXT_PUBLIC_*` variables.

| Web | Worker |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` - correct project URL | `DATABASE_URL` - same database, server credential |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` - Supabase public anon key | `GROQ_API_KEY` - provider key, required for Groq |
| `DATABASE_URL` - privileged server connection | `OPENROUTER_API_KEY` - optional fallback provider |
| `WORKER_HEALTH_URL` - public HTTPS worker base | `WORKER_SHARED_SECRET` - same high-entropy secret as web, >= 32 chars |
| `WORKER_SHARED_SECRET` - same secret as worker, >= 32 chars | `WEBHOOK_SIGNING_SECRET` - optional, >= 32 chars, necessary to send signed hooks |
| `WORKER_URL` - optional alias (takes precedence for chat) | `PORT` or `WORKER_PORT` - use the host's port |
| | `WORKER_POLL_INTERVAL_MS`, `LOG_LEVEL` - optional, defaults 2000/info |
| | `RESEND_API_KEY`, `EMAIL_FROM`, `NEXT_PUBLIC_SITE_URL` - optional completion email; set the actual public site URL if email is enabled |

`NEXT_PUBLIC_WORKER_URL` is a legacy alias, not necessary. Remove stale competing worker aliases or align them. The web service no longer needs `GROQ_API_KEY` or `OPENROUTER_API_KEY` because it only delegates chat. `TEST_USER_ID` and `SKEPTIQ_TEST_DATABASE_URL` are development-only; do not set them on production. For production email use a verified sender; skip optional email/webhooks in the first smoke test.

Supabase Authentication should have the deployed site's URL and an allow-listed `https://your-web-host/auth/confirm` callback; include the exact staging URL when testing staging. Verify sign-in using a test account you own.

## Safe order and preflight

**Critical:** do not start an old worker after applying the new migration. The earlier worker executes runtime DDL on boot which replaces the job RPC, grants authenticated callers execution and regenerates absent public share tokens. Pin both hosts to the intended new commit before resuming. Avoid continuous/deferred deploy triggering an incompatible old image.

1. Build the tagged/selected release before the maintenance window (web with staging/public config, worker image from repo root). Confirm intended deployment branch, root and build commands. Do not publish secrets.
2. Identify exact production project and take a verified, restorable owner-authorized backup/snapshot using the hosting provider or `pg_dump` with a secure credential channel. Backup schema, data and Supabase-specific auth/config according to provider guidance. Record prior deployment IDs and migration history. Do not log backup contents.
3. Pause new job creation (maintenance page/access control at host), then drain or explicitly cancel active jobs under owner authorization. Check only aggregate counts; wait until nonterminal count is zero. Stop/scale old worker instances to zero and prevent auto-restart before SQL changes. Existing read-only shared pages may stay available if safe; old web must not accept writes during cutover.
4. Apply only the pending tracked migration(s) in timestamp order, including `20260908030000_harden_job_ownership_and_leases.sql` and `20260908040000_simulation_daily_quota.sql` when pending. Use the authorized Supabase migration mechanism and inspect pending migration history first. It runs in a transaction. Never run `db reset` on production; do not manually rewrite the historical migration files.
5. Execute the read-only schema checks below. Confirm the new release's web and worker have the matching secret and point to the same database. Deploy/start the **new** worker, check restricted routes and public health, then deploy the **new** web app. Open public sample and verify auth before enabling new simulations.
6. Resume user traffic only after staging smoke success and a production smoke review. Monitor job state/heartbeat and error rates without logging secrets or customer content.

### Read-only preflight SQL (authorize access first)

These queries show aggregate state/schema only, without returning customer ideas, tokens, identifiers or messages.

```sql
-- Legacy corruption preflight: expect zero; investigate nonzero counts before cutover.
select count(*) as cross_owner_idea_jobs from public.simulation_jobs j
where not exists(select 1 from public.ideas i where i.id=j.idea_id and i.user_id=j.user_id);
select count(*) as invalid_queued_parent_jobs from public.simulation_jobs j
where j.status='queued' and j.parent_job_id is not null and not exists(
 select 1 from public.simulation_jobs p join public.ideas pi on pi.id=p.idea_id and pi.user_id=p.user_id
 where p.id=j.parent_job_id and p.user_id=j.user_id and p.status='completed'
);
-- Before cutover: expect no active or queued jobs.
select status, count(*) from public.simulation_jobs group by status order by status;
-- Migration list (if Supabase migration history exists).
select version from supabase_migrations.schema_migrations order by version;
-- Check expected roles and tables on both staging and production.
select rolname from pg_roles where rolname in ('anon','authenticated','service_role');
select to_regclass('public.simulation_jobs'), to_regclass('public.cross_examinations');
-- After migration: lease and reservation columns must exist.
select table_name,column_name from information_schema.columns
where table_schema='public' and
 ((table_name='simulation_jobs' and column_name in ('lease_token','share_token','stage_checkpoints','current_stage'))
 or (table_name='chat_requests' and column_name in ('id','status','response','user_id')));
-- Expected false, false, false, true. The worker uses a privileged DB role.
select has_table_privilege('authenticated','public.simulation_jobs','INSERT') as direct_job_insert,
 has_table_privilege('authenticated','public.cross_examinations','INSERT') as direct_chat_insert,
 has_function_privilege('authenticated','public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)','EXECUTE') as client_rpc,
 has_function_privilege('service_role','public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)','EXECUTE') as service_rpc;
-- The function must also deny anon; public sharing resolves an exact server token.
select has_function_privilege('anon','public.create_simulation_job_atomic(uuid,text,text,int,int,int,text,text,int,text,uuid,text)','EXECUTE') as anon_rpc;
select table_name, column_default from information_schema.columns where table_schema='public' and table_name='simulation_jobs' and column_name='share_token';
select conname,pg_get_constraintdef(oid) from pg_constraint where conrelid='public.simulation_jobs'::regclass and conname='simulation_jobs_status_check';
```

Expected last checks: anon RPC false, share token default null, status constraint contains `market_recon`. Legacy non-null share tokens remain valid intentionally; new reports will not be public until explicitly enabled. If existing auto-created public links must be revoked, review affected links with the owner first.

## Cost-safe staging and smoke

1. Create a separate staging Supabase project/branch and host environment, with synthetic test users and no production dataset. Apply migration chain there. Use a disposable staging-only provider key, low spend/rate limits and no billing fallback; confirm the exact Groq models and quota in the console. Free model availability changes. First use the included tests with providers disabled/mocked.
2. Check anonymously: homepage and sample report 200; worker `GET /health` 200 with status and timestamp only (no job identifier); `GET /metrics` and direct `POST /chat` denied (401 when configured; 503 when missing secret). Use `GET /health` only after authorizing a possible hosted service wake-up.
3. Check auth: two test accounts A and B. Magic link returns to correct origin; unauthenticated web chat and queue status return 401. Verify B cannot read, chat with, cancel or branch A's job even when supplied the job UUID. Use synthetic data.
4. Run **one** quick, 3-person staging simulation only after reviewing available provider quota. Disable notifications and external webhook delivery. It should traverse six phases: market reconnaissance, personas, independent reactions, clustering, cross-talk, synthesis. Confirm valid structured final report, source caveats, actual panel size and coherent step labels. The first embedding run may need a model download from Hugging Face; ensure host egress and sufficient memory/storage. In local tests LLM requests are disabled/mocked; this is the first real provider validation.
5. Test chat with one question and reissue the same request ID: exactly one stored answer. Verify a new job's share link is absent until enabled; open in a signed-out session, revoke it, confirm 404; validate owner exports still work. Test browser mobile/desktop and the empty-state dashboard. Do not run expensive concurrent simulations in production merely to prove a race: the unit/integration suite already demonstrates quota/lease invariants.
6. Record status codes and screenshots without account names, idea data or tokens. Production smoke after explicit approval should repeat only necessary health/auth checks and at most one tiny synthetic run with owner permission. Stop and diagnose if quota/model errors appear instead of repeatedly retrying.

## Recovery / rollback

- Migration failure before commit: stop, inspect error, and confirm that schema/privileges are unchanged; do not force it.
- Worker or web launch failure after committed migration: keep write traffic paused and old worker stopped. Correct environment or forward-fix the new image. Old binaries are not safe rollback targets because of their runtime DDL and outdated lease/status semantics.
- Protect any new records created after release: do not drop lease/chat tables, blindly restore an earlier snapshot, or re-enable authenticated writes as a quick rollback. For full rollback, obtain separate approval, pause all writers, compare backup/release data, reverse or restore in an isolated copy, then execute the tested recovery plan using the provider's procedures. Treat restoring from a snapshot as potentially data-destructive.
- Preserve the restorable backup until stability is confirmed; delete staging-only synthetic test resources only after review and with separate permission if necessary.

## Verified release evidence

- **Local:** 35/35 worker tests passed with no skips, including daily global/per-account quota races, legacy ownership regressions, concurrent claims, cancellation/stale leases, owner-only HTTP chat/idempotency, webhook address guards, deterministic analysis and model compatibility. Worker/web TypeScript checks passed; clean frozen-lockfile builds on Windows and Linux Node 22 generated all 13 static pages.
- **Hosted:** two small fictional 3-person, 5-turn runs completed all six stages, including a post-quota smoke run with 14,918 recorded model tokens, eight dialogue references and three roster entries. Markdown and JSON exports parsed. Actual follow-up Q&A persistence, explicit sharing/revocation and private-report isolation across two owned test accounts were verified. Anonymous chat, export and queue-status returned 401; public home/sample/login rendered at desktop, 390px and 320px widths.
- **Release:** quota migration applied to the personal project and permissions checked. Web revision 97b52d6 reached Ready after a cache-disabled redeploy; clean local Linux and Windows builds of that revision passed independently. If a later Vercel build fails in framework prerender, compare the exact commit and pinned tools in an isolated build before changing unrelated code.

These smoke tests and regressions do not establish exhaustive security coverage, sustained load capacity or hosting resource headroom. The public sample is a hand-authored illustration, not measured market evidence. No private job identifiers or test-account details are included.

## Dependency security gate: locally verified embedding migration

Next.js 15.5.29, compatible PostCSS/source-map-js/semver overrides, and Zod 4.6.6 are installed. The remaining legacy embedding dependencies have been replaced by exact `@huggingface/transformers@4.4.0` (ONNX Runtime 1.31.1, modern Sharp/protobufjs). The official full workspace `pnpm audit --prod --json` now reports **0 critical, high, moderate or low advisories** across 132 production/optional dependencies. This is a registry snapshot, not a guarantee that no vulnerability exists. Re-run it before rollout.

### Model compatibility and version boundary

The worker still uses the exact `Xenova/all-MiniLM-L6-v2` INT8 quantized ONNX model at revision `751bff37182d3f1213fa05d7196b954e230abad9` (384 finite dimensions, mean pooling, unit norm, sequential embeddings). A public tokenizer configuration reproduces legacy accent stripping (Bert clean/lowercase without broad accent removal, NFD, then remove only U+0300..U+036F). Default modern normalization was rejected because multilingual embeddings changed substantially. Both tokenizer files and provisioned local config/model SHA-256 hashes are checked; the public remote download uses the fixed revision. CPU ONNX binaries are bundled, so optional ONNX install scripts are deliberately disabled by the pnpm lifecycle policy.

Cloud Linux CPU (Node22 and Node24) verification used real inference on 30 synthetic multilingual fixtures: 30/30 exact legacy token ID sequences; minimum same-input cosine .99664, mean .999748, maximum pairwise cosine delta .01167; 30/30 top-one, 29/30 top-three sets; fixed seeded k-means partitions 16/16 and automatic silhouette partitions 4/4. Original separate 13-phrase corpus minimum cosine .99347 under the compatibility tokenizer; one near-tie ranking flipped (legacy cosine gap .0039). Exact numerical equality is not promised. The actual Windows CPU parity regression matched all 30 token ID arrays and returned minimum cosine .9966400755, pairwise maximum delta .0116713384, top-one 30/30, top-three 29/30, fixed partitions 16/16 and automatic partitions 4/4. Existing report contract tests remain valid.

New reports contain the optional, worker-controlled `embeddingVersion` field (`minilm-l6-v2-q8-751bff3-legacy-normalizer-v1-ort1.31.1`). Historical reports are not rewritten or backfilled; their version may be unknown. Branches across differing or unknown versions add a methodology caveat. No schema migration is required for this optional report JSON field, and numeric comparisons remain directional.

### Reproduce and deploy safely

The synthetic fixtures and prior-runtime vectors in `apps/worker/src/ai/fixtures` are deliberately non-customer data. The opt-in test uses `SKEPTIQ_EMBEDDING_MODEL_DIR` pointing to the provisioned, pinned model directory. With no local model the parity test skips; never count that as verified. Required files are `config.json`, `tokenizer.json`, `tokenizer_config.json`, and `onnx/model_quantized.onnx` from the exact revision. Set the optional directory in your local shell, then run `pnpm test` with the isolated test DB variables described above. Never point integration tests at production. If no model directory is configured, the worker downloads public pinned artifacts on the first embedding request (no paid inference), using its maintained library cache for ONNX. Pin the optional directory to a trusted build artifact or volume in deployment for deterministic startup.

Cloud Node22 sequential 30-person CPU workload peaked around 198 MiB, while direct large batch stress used approximately 543 MiB; preserve the existing sequential wrapper. First cold-download probe took about 60.5 seconds on cloud and peaked at 163 MiB, with verified identical ONNX hash. These measurements are not the actual Render instance: before production, build the exact Linux worker Docker image (Node22), verify native runtime on the intended plan, headroom under real worker/DB/network load, and cold-start/download behavior. A small synthetic mock-provider staging run must prove all six stages, final versioned report, auth/cancel/share behavior. Do not deploy merely because the advisory registry reports zero. Small production inference and authenticated access smoke tests have passed as recorded above. Sustained traffic, worst-case panel depths, hosted memory ceilings and provider availability beyond those runs remain unverified.

## Portfolio daily simulation quota (personal project only)

Apply `20260908040000_simulation_daily_quota.sql` only to the operator's personal Supabase project. Never run it against the previous shared project. Verify the intended project independently. Back up the personal project, pause new submissions and drain active jobs before applying once. The migration is transactional and conservatively backfills today's admitted job/recovery counts from existing personal records. It does not modify historical simulations. The old deployed web still calls the same RPC, so daily limits take effect once the migration commits; its old UI may temporarily show a generic error. The updated worker checks the new table/function at startup. Deploy the updated worker and web after migration, not before, then check health and one small authorized smoke run.

The new server-only ledger serializes reservation on the daily global row, counts at most 3 accepted attempts per account and 10 total per UTC day, preserves the existing two-active-job cap and never refunds failed, cancelled or deleted runs. A denied/invalid creation does not insert a job, idea or reservation. A crash recovery or first claim of yesterday's queued job consumes today's slot; if exhausted, it fails without another lease or AI call. Midnight UTC resets future admissions (05:30 IST). Normal create, quick create, branch and dev enqueue use the same RPC. The web action returns a structured 429-style reason/reset timestamp (Next server actions are not HTTP API status responses). The new simulation form explains the limits.

After applying, verify without submitting a paid inference request:
```sql
select to_regclass('public.simulation_daily_usage'), to_regprocedure('public.reserve_simulation_daily_slot(uuid)');
select has_table_privilege('authenticated','public.simulation_daily_usage','SELECT') as client_ledger_read,
       has_function_privilege('authenticated','public.reserve_simulation_daily_slot(uuid)','EXECUTE') as client_reserve,
       has_function_privilege('service_role','public.reserve_simulation_daily_slot(uuid)','EXECUTE') as server_reserve;
select usage_day, attempts from public.simulation_daily_usage where subject='global' order by usage_day desc limit 1;
```
Expected client privileges false, false and server true. No user data needs to be inspected for this check.

This cap bounds admitted simulation attempts, not exact LLM tokens or invoices: long panels/deeper runs, provider/stage retries, and in-flight work across midnight can still consume quota. Provider billing and model/token limits remain the actual cost guard. Persona Q&A retains its existing 30 per-hour per-user rate limit; it is separate and does not have a global daily cap. If the public demo is abused, close open inference admission or add a focused Q&A quota rather than raising provider billing. The public sample report consumes no inference. Keep old daily ledger rows only as long as needed for operational accounting; never reset the current UTC day's rows to bypass limits.
