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
**Status:** Remediation implemented; exact-head CI passed.

Both the active Express app and the shared auth middleware decoded cookie values without catching malformed percent-encoding. A malformed cookie could throw before the route handled the request.

**Change:** Cookie parsing now ignores malformed values safely. A regression test verifies that a malformed session cookie produces an unauthenticated response rather than an application error.

### RT-003 — Password hashes lacked a versioned work factor and rehash-on-login

**Severity:** Medium  
**Status:** Remediation implemented; exact-head CI passed.

The previous password service used PBKDF2-HMAC-SHA512 with 100,000 iterations and unversioned salt metadata.

**Change:** New hashes use a versioned PBKDF2-HMAC-SHA512 format with 210,000 iterations. Legacy unversioned 100,000-iteration hashes remain verifiable and are upgraded after a successful verified login. Registration and password change now require 12–128 characters. The UI no longer advertises a weak demo password.

**Tests:** Versioned hash verification, legacy hash verification, rehash-on-login, and password policy regressions are covered.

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

The rate-limit, cookie-parser, password-hash upgrade, profile-default, task-failure-state, candidate-evidence, request-input, and product-disclosure remediations passed exact-head GitHub Actions run `48620825672` on `a4f64519e6ba6ce867a9a6277745ec884eeea0b4`. The open findings remain organisational-readiness blockers. Paid checkout remains disabled, and no merge or deployment is authorised by this audit.


### RT-008 — main branch is not protected

**Severity:** High  
**Status:** Open.

GitHub currently reports the `main` branch as unprotected, with no required status checks configured. Organisational release requires branch protection or a repository ruleset that enforces pull requests, required CI checks, and restrictions on force pushes and direct writes. This setting has not been changed in this tranche.


### RT-009 — New accounts were assigned guessed public profile URLs

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The account-creation path derived LinkedIn, GitHub, LeetCode, Substack, and X URLs from a user's name. The app also loaded a fabricated candidate profile by default.

**Change:** New accounts now store empty profile URL fields. The frontend starts with an empty candidate profile and no preloaded analysis. The optional local demo account uses a generic Demo User identity, empty source URLs, and is disabled unless both `NODE_ENV=development` and `ENABLE_DEMO_SEED=true` are set. The Doodle booking URL example is blank until an operator supplies a verified external URL.

### RT-010 — Password policy and development seed controls were too permissive

**Severity:** Medium  
**Status:** Remediation implemented; exact-head CI passed.

Registration and password changes now enforce a 12–128 character range. The demo account seed is no longer created in test, staging, or production by default, and the login UI no longer exposes a demo password hint.


### RT-011 — Browser security headers were incomplete

**Severity:** Medium  
**Status:** Remediation implemented; exact-head CI passed.

The runtime previously omitted several browser security headers and exposed the Express fingerprint header.

**Change:** Express fingerprinting is disabled. Responses now set X-Frame-Options DENY, X-Content-Type-Options, Permissions-Policy, COOP/CORP, referrer policy, and production HSTS. A production Content Security Policy is currently **Report-Only** until browser resource requirements are checked; it is not yet an enforced CSP. Production proxy trust is configured for the platform's reverse proxy.

**Tests:** Added response-header coverage, including production HSTS and CSP Report-Only.

### RT-012 — Static security analysis was not configured

**Severity:** Medium  
**Status:** Remediation implemented; CodeQL workflow completed.

A scheduled CodeQL workflow now analyzes JavaScript and TypeScript on pushes to main, pull requests, and a weekly schedule. CodeQL run 48620841319 and push run 48620825821 completed successfully and uploaded analysis results. This means the analysis workflow ran; it does not mean every resulting alert has been triaged or that the code is vulnerability-free. Review the repository's Security / Code scanning alerts before release.
