# Runtime security and operational audit

**Audit date:** 2026-12-10  
**Repository:** `721189/OmniApply-Agent`  
**Branch:** `cto/career-evidence-integrity-2026-12-10`

## Scope

This pass inspected the Express runtime middleware, authentication helpers, password hashing, profile-analysis and application-generation request paths, health reporting, environment configuration, and existing automated tests.

This is a code-level engineering audit, not a penetration test, deployment review, or compliance certification.

## Findings

### RT-001 — Production rate limiting could silently become process-local

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The previous middleware fell back to an in-memory counter when Upstash Redis was not configured, returned an error, or timed out. Process-local counters do not coordinate across instances and are not a dependable production abuse-control boundary.

**Change:** Production API requests now require the shared Upstash REST backend and fail closed with HTTP 503 if it is missing or unavailable. The Redis request has a three-second timeout, response counter values are validated, and 429 responses include `Retry-After`. The in-memory fallback is restricted to non-production. The health endpoint bypasses this limiter so platform health checks can still report dependency state.

**Tests:** Added missing-backend, provider-error, and health-endpoint coverage. Existing production-mode auth tests now mock the shared limiter rather than relying on the former unsafe fallback.

### RT-002 — Malformed cookie encoding could throw during request authentication

**Severity:** Medium  
**Status:** Remediation implemented; exact-head CI pending.

Both the active Express app and the shared auth middleware decoded cookie values without catching malformed percent-encoding. A malformed cookie could throw before the route handled the request.

**Change:** Cookie parsing now ignores malformed values safely. A regression test verifies that a malformed session cookie produces an unauthenticated response rather than an application error.

### RT-003 — Password hashing parameters are hard-coded and legacy-only

**Severity:** Medium  
**Status:** Open; migration design required.

The password service uses PBKDF2-HMAC-SHA512 with 100,000 iterations and stores only hash and salt. The inspected implementation does not persist a per-hash work factor or expose a transparent rehash-on-login path.

**Required next step:** Design a versioned password-hash format and gradual rehash strategy that preserves existing account access. Do not simply change the iteration constant: doing so would invalidate existing hashes unless legacy verification remains supported. Review password length policy and login throttling together.

### RT-004 — Cookie parsing and authentication are duplicated

**Severity:** Medium  
**Status:** Open.

The active app has local authentication/cookie helpers while a separate middleware module contains similar helpers. This duplication increases the risk that security fixes are applied to one path but not another.

**Required next step:** Consolidate the active app and route modules onto one tested authentication middleware, after confirming route mounting and compatibility. Avoid refactoring the security boundary without integration tests.

### RT-005 — AI processing is request-bound, not a durable background-worker system

**Severity:** High for organisational scale  
**Status:** Open.

The inspected profile-analysis and application-generation handlers create task records, then execute the AI/scraping work inside the same HTTP request. The health response now accurately labels this as request-bound processing. The handlers now persist a generic failed task state when the request path throws, but a process restart, hard timeout, or interrupted request can still leave a task in a running state; there is no demonstrated durable queue, worker lease, retry policy, dead-letter handling, or recovery scheduler in this path.

**Required next step:** Introduce a durable queue/worker architecture or explicitly limit the product to request-bound workloads with strict timeouts and recovery. For organisational use, prefer persisted job states, idempotent workers, bounded retries, dead-letter/replay controls, and a recovery sweep for stale running tasks.

### RT-006 — Enterprise identity and organisation administration are not demonstrated

**Severity:** High for enterprise licensing  
**Status:** Open.

Existing tests cover user-to-user data isolation for selected task and job-context paths. The inspected model does not yet demonstrate organisation membership, role-based administration, SSO/SAML/OIDC enterprise configuration, SCIM lifecycle management, or organisation-scoped audit exports.

**Required next step:** Define the organisation/tenant model and role matrix before promising enterprise multi-tenancy. Extend isolation tests across API, database, files, exports, generated artifacts, and worker jobs.

### RT-007 — Production observability and incident evidence remain incomplete

**Severity:** High  
**Status:** Open.

The inspected request logging is console-based and does not demonstrate centralised structured logs, metrics, tracing, alert routing, service-level objectives, backup restore evidence, or incident/rollback exercises.

**Required next step:** Establish structured logs and request correlation, metrics and alerting, database backup/restore drills, documented incident response, and tested rollback.

## Release decision

The rate-limit, cookie-parser, task-failure-state, candidate-evidence, request-input, and product-disclosure remediations passed exact-head GitHub Actions run `48617846681` on `4be949049d933a86cad8e8bdbabf7ca6d3b50f0b`. The open findings remain organisational-readiness blockers. Paid checkout remains disabled, and no merge or deployment is authorised by this audit.


### RT-008 — main branch is not protected

**Severity:** High  
**Status:** Open.

GitHub currently reports the `main` branch as unprotected, with no required status checks configured. Organisational release requires branch protection or a repository ruleset that enforces pull requests, required CI checks, and restrictions on force pushes and direct writes. This setting has not been changed in this tranche.
