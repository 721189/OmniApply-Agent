# Phase 1 — Cross-account authorization audit

**Scope:** authenticated account-to-account isolation in the Express API and SQLite/PostgreSQL adapter surface.  
**Reviewed head:** `cto/career-evidence-integrity-2026-12-10` at `9673622141084959e91677c52753f824f94b6458`.  
**Status:** implementation review and regression coverage in progress; not a penetration-test certification.

## Findings

### Positive controls observed

- Authenticated user identity is derived from a verified session token, not request-body `userId`.
- Candidate analysis reads are keyed by the authenticated user ID.
- Saved platform URLs are read and written using the authenticated user ID.
- Job creation generates its own ID and assigns `userId` from the authenticated session.
- Job reads, updates, status changes, offer updates, calendar exports and deletion first scope the lookup by both job ID and owner ID. Database update/delete methods repeat the owner condition.
- Task detail lookup checks the task's stored owner; task list results are filtered by the authenticated owner.
- Referenced job context in AI chat is fetched with `getJobForUser` before it is included in the model prompt.
- User export/import is scoped to the authenticated account; imported jobs receive new IDs and the authenticated owner ID.
- Profile update persistence currently allowlists display name/title/location/avatar fields; privilege, identity, password and subscription fields are not updated from the request body.
- Metrics and migration inspection endpoints require separate configured secrets and return not-found when the secret is absent or invalid.

### Architectural limitations

- This is currently an individual-account isolation model, **not organisation-level multi-tenancy**. There are no organisation memberships, tenant roles, RBAC policy engine, SSO or SCIM controls.
- Task ownership has now been promoted into the relational schema by migration v7: existing owner IDs are backfilled from task JSON and an indexed `user_id` column supports owner-scoped reads and deletes.
- Task writes now use a single `INSERT ... ON CONFLICT ... DO UPDATE ... WHERE existing_owner = incoming_owner` statement. A conflicting task ID owned by another account results in zero changed rows and is rejected, avoiding the previous read-then-write race.
- Guest chat identifiers are bearer capabilities: possession of the guest cookie grants access to that guest conversation. They are generated with UUID entropy in the active API path; they must never be logged or exposed in URLs or analytics.
- This review does not establish safety against SQL/database administrator access, compromised application credentials, malicious dependencies, or infrastructure-level compromise.

## Regression coverage added

`tests/tenant_api_authorization.test.ts` adds API-level checks that a second verified account cannot:

- read another account's candidate analysis, saved URLs, tasks, jobs or activity;
- retrieve another account's job calendar;
- update job details, status or offer data;
- delete another account's job;
- reference another account's job in AI chat context;
- mass-assign account identity, verification, subscription, password-hash or token-version fields through profile update.

The existing `tests/tenant_isolation.test.ts` already covers task list/detail isolation, referenced-job isolation, immutable job ownership, protected operational endpoints, guest ID issuance, unverified sessions and import ID reassignment.

## Phase 1 acceptance criteria

- [x] API authorization matrix passes on the pre-migration test head (`e56092d`); the migration/atomic-write extension is awaiting exact-head CI.
- [ ] Exact-head full test suite, TypeScript check and production build pass with migration v7.
- [ ] Review all authenticated routes and all DB methods reachable from them; no unreviewed sensitive route remains.
- [ ] Fix any confirmed cross-account read/write, IDOR, mass-assignment or privilege-escalation finding.
- [ ] Add PostgreSQL-backed authorization tests, not SQLite-only evidence.
- [ ] Review session revocation, account deletion cascades, guest-chat capability handling and PostgreSQL race conditions.
- [ ] Independent security review / penetration test completed before organisational pilot.

**Decision:** Phase 1 is not complete until the full route and persistence review, exact-head CI, and PostgreSQL-backed tests are complete. Passing these tests is necessary but not sufficient for production approval.
