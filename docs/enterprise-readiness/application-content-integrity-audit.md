# Application content integrity audit

**Audit date:** 2026-12-10  
**Repository:** `721189/OmniApply-Agent`  
**Branch:** `cto/career-evidence-integrity-2026-12-10`

## Executive finding

A second high-severity trust defect existed downstream of profile analysis. Resume generation, application fallback, recruiter follow-ups, and the ATS scan could present unsupported candidate claims, fictional project descriptions, fake profile links, arbitrary ATS scores, and callback-probability estimates.

These outputs could be copied into real job applications. That creates reputational and employment risk for users and is not acceptable for an organisational product.

## Findings and remediation

### ACI-001 — Resume generation converted skills into employment history

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The resume generator previously converted LinkedIn achievements and generic candidate strengths into employer/role/duration entries. It also inserted generic implementation claims when repository or portfolio descriptions were missing, and generated generic LinkedIn/LeetCode URLs.

**Change:** Employment history remains empty until structured candidate-provided employment records exist. Project entries now use retrieved descriptions/metadata only, and fake LinkedIn/LeetCode links are removed. A regression test covers a repository with no description and asserts that no implementation claims are invented.

### ACI-002 — Application fallback created first-person professional claims

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

The deterministic fallback generated claims about full-stack production experience, architecture, performance, leadership, and specific projects that were not present in candidate data.

**Change:** Fallback text now uses explicit candidate-input placeholders for experience, achievements, work authorisation, salary, availability, motivation, and screening answers. It does not invent projects, ATS scores, or strengths. AI generation is skipped when no retrieved candidate evidence is available.

### ACI-003 — Recruiter follow-up sequence invented candidate and company activity

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

Follow-up templates assumed a default TypeScript background, claimed the candidate had been following company updates, and stated that a technical artifact had been created when none was supplied.

**Change:** Templates use source-derived technologies only, request candidate input for missing evidence and company research, and explicitly prohibit sending the technical-artifact follow-up without a real candidate-owned artifact.

### ACI-004 — ATS scan generated unsupported match scores and callback probabilities

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

The ATS endpoint asked the model to produce numeric ATS scores, grades, and recruiter callback probabilities without a validated benchmark or predictive model. The UI advertised 95%+ results and compatibility with named ATS products.

**Change:** The endpoint now returns exact keyword overlaps filtered against the supplied resume and job-description text. It does not return an ATS score or callback prediction. The UI explicitly says the scan is not an employer-specific parser simulation or compatibility certification.

### ACI-005 — Candidate review was not a release gate in the application workflow

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

Generated content could be marked as applied without explicit candidate confirmation. Older saved packages also lacked a review marker.

**Change:** Generated packages carry candidate-review warnings. The reviewer UI requires explicit confirmation before marking an application as applied, resets confirmation when drafts change, and includes warnings in exports. Legacy packages without a recorded review confirmation are also gated.

### ACI-006 — Default sample identity and generated profile URLs could be mistaken for real candidate data

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The app preloaded a fictional candidate identity and public profile URLs. Account creation also guessed profile URLs from the user's name, and the optional demo seed could be created in any non-production environment.

**Change:** The app now starts with an empty profile and no preloaded analysis. New accounts store empty source URLs. The local demo seed is generic, has no profile links, and requires explicit development-only opt-in. Sample job templates are labelled as illustrative and cannot be submitted as real job inputs without replacement.

### ACI-007 — Marketing and workflow surfaces overstated product capabilities

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The UI included hard-coded ATS percentages, callback predictions, performance benchmarks, a worker SLA, claims of autonomous application submission, and unverified Doodle advisory/calendar services.

**Change:** Unsupported numbers and guarantees were removed. The ATS tool is described as exact keyword overlap only; task telemetry now reports request-bound task records; Doodle is described as an external link only; paid checkout is clearly disabled; and generated drafts require candidate review.

## Remaining limitations

- AI-generated free-text cover letters, pitches, and platform-specific responses remain drafts; prompt constraints cannot guarantee factual correctness. The review gate is a safeguard, not a substitute for a future claim-to-source validator.
- Candidate-provided resume text and employment history still need structured capture, provenance, and candidate confirmation.
- ATS keyword overlap is not an ATS parse score, compatibility certification, or hiring prediction.
- The application workflow still requires end-to-end testing with real candidate evidence and manual review by representative users.

## Validation

Regression coverage was added for:
- Resume output with no employment evidence and a repository with no description.
- Follow-up templates with no candidate skills or project evidence.
- Application fallback when the AI provider fails and no candidate evidence exists.
- ATS keyword filtering and rejection of model-generated scores and callback predictions.

GitHub Actions run `48620825672` passed TypeScript typecheck, the full Vitest suite, and production build on exact head `a4f64519e6ba6ce867a9a6277745ec884eeea0b4`.

## Release decision

**Not approved for organisational use yet.** Content integrity is only one release gate. Security, tenant isolation, durable job processing, billing lifecycle, observability, backup/restore, privacy, and independent review remain open.
