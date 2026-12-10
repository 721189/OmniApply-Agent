# Candidate evidence integrity audit

**Audit date:** 2026-12-10  
**Repository:** `721189/OmniApply-Agent`  
**Audit branch:** `cto/career-evidence-integrity-2026-12-10`  
**Baseline:** `89070d4c110cf817d82cb48f224d22cc73c50102`  
**Validated branch head:** `a4f64519e6ba6ce867a9a6277745ec884eeea0b4`  
**Exact-head CI:** `48620825672` (typecheck, Vitest, production build passed)

## Executive finding

The candidate-analysis path contained a high-severity trust defect: when the caller omitted profile URLs, the live `POST /api/analyze-profiles` route supplied hard-coded example identities and proceeded as though they were the candidate's sources. The synthesis prompt and deterministic fallback also contained generic skills, experience, achievements, and profile-quality claims that were not supported by retrieved evidence.

This could produce a plausible but inaccurate candidate dossier and allow unsupported claims to flow into downstream application material. That is unacceptable for a product intended to support hiring and career decisions.

## Scope inspected

- Live route in `server/app.ts` (`POST /api/analyze-profiles`).
- Candidate synthesis and fallback logic in `server/services/analyzer.ts`.
- Existing evidence-grounding and tenant-isolation tests.
- The separate `server/routes/profiles.ts` file was inspected and found not to be mounted by `server/app.ts`; it is not the active endpoint for this workflow.

## Findings and remediation

### CEI-001 — Example candidate identities used when input was absent

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The live route substituted sample GitHub, LeetCode, Substack, LinkedIn and X URLs when `urls` was missing. This meant an empty request could trigger analysis against unrelated example identities.

**Change:** The live route now requires at least one non-empty profile URL or resume/background text and returns HTTP 400 with `CANDIDATE_EVIDENCE_REQUIRED` before creating a task. The example-identity fallback has been removed, and the application no longer preloads a sample candidate or guessed public profile URLs. A regression test covers both a missing `urls` object and an empty object, and asserts that no task is created.

### CEI-002 — Unsupported facts embedded in the AI prompt

**Severity:** High  
**Status:** Remediation implemented; exact-head CI passed.

The prompt's example output schema included a default technology stack, two years of experience, generic achievements, generic industry domains, and a high market-fit score. Those values could be repeated as if they described the candidate.

**Change:** Prompt defaults are now empty or explicitly unavailable. The instructions prohibit inventing experience, employers, education, achievements, skills, metrics, seniority, or market-fit scores. LinkedIn and X/Twitter content is explicitly identified as not retrieved by this service.

### CEI-003 — Model output could overwrite source-derived metrics

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

Previously, model-generated GitHub, LeetCode, Substack, portfolio, and LinkedIn values could be accepted into the resulting dossier even though deterministic scraper results were available.

**Change:** Verified skill categories, GitHub metrics, LeetCode metrics, Substack details, portfolio projects, and LinkedIn/Twitter availability are now constructed from retrieved source data rather than copied from model-generated fields. LinkedIn and Twitter/X are marked as not analyzed because their profile content is not fetched by this service. Market-fit scores and generic strengths/advantages remain unavailable rather than being fabricated.

### CEI-004 — Deterministic AI fallback contained generic candidate claims

**Severity:** High  
**Status:** Remediation implemented; exact-head CI pending.

The fallback path inserted generic JavaScript/TypeScript/React/Node skills and generic claims about full-stack delivery, responsiveness, and production readiness even when no corresponding evidence was retrieved.

**Change:** Fallback skills are now derived only from successfully retrieved portfolio, GitHub, and LeetCode data. Generic strengths, competitive advantages, and market-fit scores are empty/unavailable. Fallback summaries disclose when profile content could not be retrieved.

## Remaining limitations

- The profile tagline and executive summary are now deterministic source-availability disclosures rather than model-generated claims. AI-generated application narrative still requires candidate review and a future claim-to-source validation layer.
- Resume/background text is candidate-supplied input, not independently verified evidence; downstream UI and exports should preserve that distinction.
- LinkedIn and X/Twitter URLs are accepted as input but their content is not fetched by the current analyzer. These sources must remain explicitly unavailable until a compliant, reliable integration exists.
- Additional tests are still needed for prompt-injection resistance from scraped pages, malformed model output, partial scraper failures, stale cached analysis, and source provenance through resume/application generation.
- This audit is not a penetration test, privacy assessment, or organisational approval.

## Validation

A regression test was added at `tests/profile_evidence_required.test.ts`.

GitHub Actions run `48620825672` passed TypeScript typecheck, the full Vitest suite, and production build on exact head `a4f64519e6ba6ce867a9a6277745ec884eeea0b4`. Earlier intermediate runs failed and were corrected; those intermediate SHAs are not release evidence.

## Release decision

**Not approved for organisational use yet.** Candidate evidence integrity is one release gate among security, privacy, tenant isolation, billing, operational recovery, and product-quality gates. Paid checkout remains disabled, and no deployment or merge is authorised by this audit.
