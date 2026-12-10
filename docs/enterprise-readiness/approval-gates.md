# OmniApply organisational-readiness approval gates

This document defines the evidence required before OmniApply is approved for organisational use. A passing build or successful demo is not, by itself, approval.

## Release principles

- Preserve candidate consent, privacy, and control over their career data.
- Never represent inferred or unavailable information as verified evidence.
- Never grant paid entitlements without independently verified payment.
- Never silently move production data to ephemeral or weaker storage.
- Prefer deny-by-default behaviour for authentication, authorisation, billing, and data access.
- Every release claim must be supported by tests, operational evidence, or documented limitations.

## Gate 0 — reproducible engineering baseline

- [ ] A clean checkout installs with the committed lockfile using the documented Node.js version.
- [ ] Typecheck, unit/integration tests, and production build pass in CI.
- [ ] CI failures are fixed at source; tests are not deleted, skipped, or weakened to obtain a green run.
- [ ] Runtime, dependency, and deployment configuration are documented.
- [ ] A recognised software licence is present and consistent with repository claims.

## Gate 1 — security and data integrity

- [ ] Production startup fails closed when the durable database is unavailable or migrations fail.
- [ ] No production fallback to local, in-memory, or ephemeral storage is possible.
- [ ] Payment orders are server-created and bound to an authenticated account, plan, amount, and currency.
- [ ] Entitlements activate only after provider-verifiable payment confirmation; activation is idempotent.
- [ ] Webhook authenticity, replay protection, refunds, cancellations, and expiry are covered.
- [ ] Portfolio and external URL fetching is protected against SSRF, DNS rebinding, unsafe redirects, and oversized responses.
- [ ] Authentication endpoints do not disclose verification codes or sensitive account state.
- [ ] Cookie-authenticated mutations have CSRF/origin protections.
- [ ] Every user- and organisation-scoped query enforces ownership and tenant boundaries.

## Gate 2 — trustworthy career intelligence

- [ ] Every extracted claim records source, timestamp, provenance, and confidence.
- [ ] Failed or unavailable integrations never invent candidate skills or experience.
- [ ] User-provided, externally observed, and AI-inferred claims are visibly distinct.
- [ ] Generated application content is traceable to candidate evidence and job requirements.
- [ ] Users can inspect, correct, and remove profile evidence.
- [ ] Job-fit and resume-quality claims are benchmarked; unsupported guarantees are removed.

## Gate 3 — operational readiness

- [ ] Production secrets are managed outside source control and rotated safely.
- [ ] Structured logs, request correlation, metrics, error reporting, and actionable alerts exist.
- [ ] Database backups and restore drills are demonstrated.
- [ ] Incident response, rollback, retention, deletion, and recovery procedures are documented.
- [ ] Load, abuse, and failure-mode tests cover critical workflows.
- [ ] Privacy notice, terms, cancellation/refund policy, and support process are ready.

## Gate 4 — organisational readiness

- [ ] Organisations, members, roles, and permissions are explicit and tested.
- [ ] Tenant isolation is tested across API, database, files, exports, and background jobs.
- [ ] Audit events exist for sensitive administrative and candidate-data actions.
- [ ] Candidate consent and data-sharing scope are visible and revocable.
- [ ] Data processing terms, retention controls, and a security contact are available.
- [ ] A controlled pilot has named owners, success criteria, support coverage, and an exit plan.

## Approval decision

Approval is evidence-based and scoped. Passing the gates for a controlled pilot does not imply approval for unrestricted production, regulated data, or enterprise-wide deployment. Any unresolved critical/high security issue, payment bypass, cross-tenant data exposure, or production data-loss path blocks approval.
