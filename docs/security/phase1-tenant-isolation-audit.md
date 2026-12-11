# Phase 1 — Cross-account authorization audit

**Scope:** authenticated account-to-account isolation across the Express API, billing/ATS routers, and SQLite/PostgreSQL persistence.
**Reviewed branch:** `cto/tenant-isolation-phase1-2026-12-11`.
**Validated implementation head:** `18e976556e10dd0c521e110e27b96b03f2404c87`.
**Status:** Exact-head CI, PostgreSQL 16 integration tests, and CodeQL passed on `18e976556e10dd0c521e110e27b96b03f2404c87`. This is not a penetration-test certification.

## Route review

### Authenticated, owner-scoped routes

Reviewed the routes in `server/app.ts`, `server/routes/billing.ts`, and `server/routes/ats.ts`.

- Profile URLs, candidate analysis, profile analysis, application generation, job listing/creation/update/status/offer/calendar/deletion, task list/detail, user export/import, and activity history derive the owner from the verified session returned by `getUserFromReq`.
- Job read/update/delete paths use job ID plus authenticated owner ID. The database update and delete statements repeat the owner predicate; job insertion uses a plain INSERT so a colliding ID cannot replace another account's row.
- Task list/detail/delete use owner-scoped SQL. Task upsert uses one conflict statement with an owner equality predicate; a task ID collision from a different account is rejected atomically.
- AI chat loads candidate analysis and referenced jobs using the authenticated account ID before adding the context to the model prompt.
- Billing order creation and payment verification require an authenticated account and query/update orders with that account ID. The webhook is intentionally unauthenticated at the session layer but requires a valid Razorpay HMAC signature and durable event deduplication. Legacy direct tier activation is disabled.
- ATS keyword scanning is intentionally public and stateless: it does not persist submitted resume/job text or attach it to an account.
- Public health, pricing/config, and guest subscription information expose no account records. Metrics and migration inspection require separate configured secrets.

### Security findings fixed during this review

1. **Session ledger lookup was fail-open.** A database exception while checking whether a signed token existed in `user_tokens` was swallowed, allowing the signed token to be accepted. The lookup now must succeed and match the token owner; database errors propagate and authentication fails closed.
2. **Logout could claim success after failed revocation.** `revokeToken` no longer swallows database errors, and the logout route returns service unavailable when durable revocation cannot be confirmed.
3. **Account deletion was not atomic.** The previous sequence deleted the user and child rows through separate operations. It now deletes owner records and the user row inside one PostgreSQL or SQLite transaction; rollback occurs on failure. Session-cache entries are evicted only after commit.
4. **Guest conversation IDs are bearer capabilities.** The active API issues UUID-based guest IDs in HttpOnly, SameSite cookies and now rejects caller-selected IDs outside the generated UUID format. The billing and stateless ATS responses no longer return guest IDs in JSON.

### Session and deletion semantics

- Session tokens are HMAC-signed, expire, and include a token version checked against the current user record.
- Logout deletes the individual token from the durable session ledger.
- Password change and revoke-all-sessions increment token version and remove stored session rows, invalidating existing sessions.
- Account deletion removes user-owned tokens, candidate analysis, jobs, tasks, chat messages, activity, and the user row in one transaction. Payment orders are removed through their declared user foreign-key cascade; webhook event references are set null by their declared FK behavior.

## Persistence and regression coverage

- Migration v7 (`007_task_owner_isolation`) adds `agent_tasks.user_id`, backfills owner IDs from task JSON, and adds an owner/created-time index in PostgreSQL and SQLite.
- API-level tests cover cross-account reads and writes for candidate analysis, saved URLs, jobs, tasks, activity, calendar export, job mutation/deletion, AI chat referenced-job context, and profile mass-assignment.
- Additional tests cover task ID collision races, logout token revocation, owner-data deletion, guest cookie entropy/HttpOnly behavior, rejection of caller-chosen guest IDs, and non-disclosure of guest IDs in billing responses.
- CI includes a PostgreSQL 16 service job that runs TypeScript validation plus focused migration, tenant-isolation, session, registration, and end-to-end tests; the normal CI job retains the full SQLite suite and production build.
- PostgreSQL upsert translation now removes trailing SQLite statement terminators before appending `ON CONFLICT`, and PostgreSQL initialization retains its pool on migration failure so it cannot fall through to an empty-path SQLite database.
- PostgreSQL migrations acquire a session-scoped advisory lock before schema creation/version inspection, preventing concurrent workers from racing on catalog objects.
- A dedicated PostgreSQL integration test runs two migration runners concurrently, verifies migration v7 and its owner column, and proves a competing account cannot claim an existing task ID.

## Phase 1 acceptance criteria

- [x] Route review across app, billing, and ATS routes; public/guest routes and secret-gated operational routes are explicitly classified.
- [x] Fix session-ledger fail-open behavior and make logout failure visible.
- [x] Make account deletion transactional for both supported database engines.
- [x] Harden guest capability cookie validation and remove guest IDs from unrelated API response bodies.
- [x] Add task ownership race, logout revocation, and account deletion regression tests.
- [x] Exact-head SQLite CI, TypeScript, full test suite, and production build pass (CI run `48701276313`).
- [x] PostgreSQL 16 focused integration suite passes: 8 test files, 34 tests; includes concurrent migrations, migration v7, task ownership conflict, session, route, registration, and E2E checks (CI run `48701276313`).
- [x] Reviewed exact-head CI logs for `18e976556e10dd0c521e110e27b96b03f2404c87`; all CI jobs passed. CodeQL run `48701281114` passed.
- [ ] Independent security review / penetration test completed before organisational pilot.

**Decision:** The engineering CI acceptance gate for Phase 1 is met on exact head `18e976556e10dd0c521e110e27b96b03f2404c87`. The PR remains open for human review; independent security review / penetration testing is still required before an organisational pilot. A passing test suite is necessary but not sufficient for production or organisational approval.
