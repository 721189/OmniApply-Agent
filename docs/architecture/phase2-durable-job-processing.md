# Phase 2 — Durable Background Job Processing

**Branch:** `cto/durable-job-processing-phase2-2026-12-11`  
**Base:** Phase 1 tenant-isolation branch  
**Status:** Automated engineering acceptance passed on implementation head `2c9c085f1654f2065d5cf2a2b87e5a9816c9e5c3`; staging worker recovery verification remains open.  
**Delivery semantics:** At-least-once execution; not exactly-once.

## Problem being addressed

Profile analysis and application generation previously ran inside Express request handlers. The API wrote progress records, but there was no independent worker, durable queue, lease, retry schedule, or crash recovery. A client disconnect or API process restart could interrupt work without a reliable recovery path.

## Architecture

1. The authenticated API derives `user_id` from the verified session. It never accepts an owner ID from the request body.
2. The API validates and bounds the input, creates a `queued` task, and transactionally inserts the task plus its `background_jobs` row.
3. A separate worker process polls PostgreSQL and claims one due job in a transaction using `FOR UPDATE SKIP LOCKED`.
4. The worker owns a time-limited lease and periodically refreshes its heartbeat. Progress callbacks persist task stage/progress/logs under the same lease.
5. On success, the worker persists the domain result and atomically acknowledges the queue row and task.
6. On failure, the worker schedules a bounded exponential retry. After the configured attempt limit, the queue row becomes `dead_letter` and the account-visible task becomes `failed`.
7. An authenticated owner can replay only their own dead-lettered task. Replay resets attempts and preserves the original task ID.
8. The UI polls the owner-scoped task endpoint and renders persisted progress/results.

## Persistence model

Migration v8 creates `background_jobs` and `background_workers` with:
- task and owner foreign keys with cascade deletion;
- constrained job type/status and bounded attempt count;
- JSON payload, availability time, lease owner/time, heartbeat, last error;
- completion/dead-letter timestamps;
- worker hostname/process identity, active task marker, and heartbeat timestamps;
- claim, owner-history, and owner-scoped idempotency indexes.

The task row remains the account-visible status/result projection. Successful completion clears the original queue payload. Dead-lettered payloads are retained for owner-authorized replay and are removed by account deletion.

## Reliability and concurrency

- PostgreSQL row-level locking and `SKIP LOCKED` allow multiple worker processes without duplicate concurrent claims.
- Expired running leases are reclaimable. A job that has exhausted its attempts and whose lease expires is moved to dead letter.
- Worker heartbeat refreshes the lease during long model/API calls.
- Retry delay is exponential and capped; with the current three-attempt policy, failures before attempts two and three are delayed by 5 seconds and 10 seconds respectively.
- Application IDs are deterministic per task, and profile analysis persistence is keyed by account, making retry side effects idempotent.
- Workers stop claiming new work on SIGTERM/SIGINT and finish their active task before exit.
- Idempotency keys are scoped to the authenticated owner, preventing one account from colliding with another account's request key.

This system provides **at-least-once** delivery. A crash after a domain write but before queue acknowledgement can cause the handler to run again. Exactly-once execution is not claimed.

## Runtime requirements

The API and every worker must use the same shared PostgreSQL `DATABASE_URL`. The worker has no public HTTP port. Build artifacts are `dist/server.cjs` and `dist/worker.cjs`.

- API start: `npm start`
- Worker start: `npm run worker`
- Local TypeScript worker: `npm run worker:dev` (still requires shared PostgreSQL)
- Poll interval: `JOB_POLL_INTERVAL_MS` (default 1000)
- Lease duration: `JOB_LEASE_SECONDS` (default 90; worker-supported range 30–900 seconds)

Embedded SQLite remains useful for local data development and tests, but the API rejects asynchronous job submissions when it is selected. Separate processes must not share the SQL.js in-memory connection.

## Security and data handling

- The owner is derived exclusively from the authenticated session.
- Task reads and replay are owner-scoped.
- Queue payloads are not written to application logs.
- Worker failure logs redact provider/payload details; persisted errors are generic.
- Successful queue payloads are cleared. Failed payloads remain only for replay and account deletion cascades them.
- Existing profile/job data ownership controls remain in effect.
- Worker liveness, queue counts, and oldest queued-job age are exposed only through the existing secret-gated `/api/metrics` endpoint.

## Acceptance evidence required

- [x] TypeScript validation, full SQLite test suite, and production build pass on implementation head `2c9c085f1654f2065d5cf2a2b87e5a9816c9e5c3` (CI run `48703801874`: 25 test files / 124 tests passed, 2 files / 4 tests skipped).
- [x] PostgreSQL 16 migration and queue integration suite passes (CI run `48703801874`: 10 test files / 41 tests passed).
- [x] Concurrent claim test proves only one worker gets a given lease.
- [x] Retry delay, max attempts, dead-letter, owner-only replay, worker liveness, and stale-lease recovery tests pass.
- [x] API integration tests prove 202 enqueue, idempotency, owner-scoped task status/replay, and SQLite fail-closed behavior.
- [x] CodeQL passes on implementation head `2c9c085f1654f2065d5cf2a2b87e5a9816c9e5c3` (run `48703801266`).
- [ ] A staging worker process is deployed and restart/recovery is verified before production sign-off.

## Known release gates / limitations

- CI validates the queue primitives against PostgreSQL, but staging restart/recovery and real provider failure drills still require a deployed worker and configured provider credentials.
- Current worker executes one job at a time per process; scale horizontally by adding worker instances after measuring provider quotas and database capacity.
- Dead-letter replay is owner-authorized; operator-only administrative replay and queue purge controls are not implemented.
- No completion-time SLA, worker autoscaling policy, alert routing, or external observability integration is claimed.
- Phase 2 does not replace independent security review or organisational readiness work.


## Free-first bounded runner mode

The worker can also run as a short-lived batch process for early staging and low-volume evaluation:

- Build only the worker bundle with `npm run build:worker`.
- Set `WORKER_MAX_JOBS` to a positive integer (1–100) to cap the number of claimed jobs per process. The default `0` preserves continuous-worker behavior.
- Set `WORKER_EXIT_WHEN_IDLE=true` to exit successfully after one empty queue poll. This is intended for scheduled runners; continuous workers should leave it false.
- A bounded runner exits non-zero if it cannot poll PostgreSQL. It unregisters its worker record on normal shutdown.
- GitHub Actions can invoke this mode on a schedule (15-minute cadence) using repository secrets `DATABASE_URL` and `GEMINI_API_KEY`. The workflow must be present on the repository default branch before scheduled events are active. Scheduled execution is best-effort and is not real-time processing.
- Configure a workflow timeout. If a runner is forcibly terminated during a job, the existing lease-expiry recovery makes the job eligible for retry; execution remains at-least-once.

This is a cost-conscious staging/low-volume option, not a production SLA or a substitute for an always-on worker. It has no additional compute bill for a public repository's standard GitHub-hosted Actions runner usage under GitHub's published policy, but provider API usage and database quotas may still incur costs.
