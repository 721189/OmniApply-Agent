# OmniApply AI — Career Application Workspace

[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)](https://reactjs.org/)
[![Express](https://img.shields.io/badge/Express-4.x-000000?style=flat-square&logo=express&logoColor=white)](https://expressjs.com/)
[![Tailwind CSS](https://img.shields.io/badge/TailwindCSS-v4-38B2AC?style=flat-square&logo=tailwind-css&logoColor=white)](https://tailwindcss.com/)
[![Gemini](https://img.shields.io/badge/Gemini_2.5_Flash-Google_AI-4285F4?style=flat-square&logo=google&logoColor=white)](https://ai.google.dev/)
[![Status](https://img.shields.io/badge/Release-v2.0_Preview-emerald?style=flat-square)]()
[![License](https://img.shields.io/badge/License-not%20yet%20published-lightgrey?style=flat-square)](#licensing)

**OmniApply AI** is an engineering-first career assistant and application preparation engine. It can retrieve public technical signals from supported **GitHub, LeetCode, Substack, and portfolio** sources, and accept candidate-provided resume/background text. LinkedIn and X/Twitter profile content is not currently retrieved. It helps prepare ATS-oriented resume drafts, platform-specific pitches (**Wellfound, LinkedIn, Internshala, Greenhouse, Lever**), recruiter follow-up drafts with downloadable calendar reminders, and offer-negotiation scenarios. Candidate review is required before use.

---

## 📑 Table of Contents

- [📊 Interactive System Architecture & Infographics](#-interactive-system-architecture--infographics)
  - [1. End-to-End Application Synthesis Pipeline](#1-end-to-end-application-synthesis-pipeline)
  - [2. Multi-Signal Footprint Ingestion Flow](#2-multi-signal-footprint-ingestion-flow)
  - [3. Billing & Advisory Status](#3-billing--advisory-status)
  - [4. Job Application State Machine](#4-job-application-state-machine)
- [⚖️ Honest Comparison: OmniApply vs. Generic AI Prompting](#️-honest-comparison-omniapply-vs-generic-ai-prompting)
- [🌟 Key Core Capabilities](#-key-core-capabilities)
  - [1. Real Signal Ingestion & Live Scrapers](#1-real-signal-ingestion--live-scrapers)
  - [2. ATS-Compliant Single-Column Resume & LaTeX Generator](#2-ats-compliant-single-column-resume--latex-generator)
  - [3. Recruiter Follow-up Drip Sequencer & RFC 5545 .ICS Sync](#3-recruiter-follow-up-drip-sequencer--rfc-5545-ics-sync)
  - [4. Salary Negotiation & 409A Equity Valuation Calculator](#4-salary-negotiation--409a-equity-valuation-calculator)
  - [5. Platform-Tailored Adapters (Wellfound, LinkedIn, Internshala)](#5-platform-tailored-adapters-wellfound-linkedin-internshala)
  - [6. Billing & Advisory](#6-billing--advisory)
  - [7. Fail-Closed PostgreSQL & Local SQLite WASM Engine](#7-fail-closed-postgresql--local-sqlite-wasm-engine)
- [📡 Comprehensive API Reference](#-comprehensive-api-reference)
- [🛠️ Tech Stack & Security Model](#️-tech-stack--security-model)
- [🚀 Local Development & Quickstart](#-local-development--quickstart)
- [💡 Honest Disclosures & Operational Constraints](#-honest-disclosures--operational-constraints)

---

## 📊 Interactive System Architecture & Infographics

### 1. End-to-End Application Synthesis Pipeline

```mermaid
flowchart TD
    subgraph SignalIngestion["1. Multi-Platform Ingestion"]
        GH["GitHub REST API<br/>• Repos & PRs<br/>• Language AST<br/>• Commit cadence"]
        LC["LeetCode GraphQL<br/>• DSA Percentiles<br/>• Tag Breakdown<br/>• Solved Totals"]
        SS["Substack RSS<br/>• Technical Essays<br/>• Architecture Posts<br/>• Voice DNA"]
        PF["Candidate-provided resume text / public portfolio<br/>• Retrieved page content<br/>• Parsed projects and skills<br/>• Source URLs and evidence snippets"]
    end

    subgraph NormalizationEngine["2. Candidate Intelligence Core"]
        NORM["Signal Sanitizer & Scraper Fallback"]
        DOSSIER["Candidate Dossier<br/>• Retrieved source signals<br/>• Source-linked evidence snippets<br/>• AI-generated narrative requires review"]
    end

    subgraph JobAnalysis["3. Job Posting Analysis"]
        JD["Job Description Input<br/>(URL or Text)"]
        PARSE["Prerequisite Parser<br/>• Hard Tech Stack<br/>• Tooling Minimums<br/>• Soft Qualifications"]
        GAP["Keyword & Density Matcher<br/>• Gap Analysis<br/>• Relevance Rubric"]
    end

    subgraph SynthesisEngine["4. Gemini 2.5 Flash Synthesis Engine"]
        PROMPT["Structured Grounding Prompt<br/>(Strict Anti-Fabrication Constraints)"]
        GEN["Multi-Artifact Compilation"]
    end

    subgraph ArtifactGeneration["5. Tailored Application Package"]
        RES["ATS Single-Column Resume<br/>• Markdown & LaTeX<br/>• Real Code PR Citations"]
        PITCH["Platform-Specific Pitches<br/>• Wellfound Founder Note<br/>• LinkedIn Recruiter InMail<br/>• Internshala Answers"]
        FOLLOW["4-Stage Follow-up Cadence<br/>• Day 3, 7, 14, 21<br/>• RFC 5545 .ICS Calendar File"]
        NEG["Compensation Planner<br/>• Levels.fyi Market Percentiles<br/>• 409A Equity Vesting Model"]
    end

    GH --> NORM
    LC --> NORM
    SS --> NORM
    PF --> NORM
    NORM --> DOSSIER

    JD --> PARSE --> GAP
    DOSSIER & GAP --> PROMPT
    PROMPT --> GEN

    GEN --> RES
    GEN --> PITCH
    GEN --> FOLLOW
    GEN --> NEG
```

---

### 2. Multi-Signal Footprint Ingestion Flow

```mermaid
sequenceDiagram
    autonumber
    actor Candidate as User / Candidate
    participant Client as OmniApply React UI
    participant Server as Express / Node API
    participant Scrapers as Multi-Platform Scraper Engine
    participant Gemini as Gemini 2.5 Flash
    participant Worker as Durable Background Worker
    participant DB as PostgreSQL queue / SQLite dev store

    Candidate->>Client: Input GitHub, LeetCode, Substack, portfolio URLs or resume text
    Client->>Server: POST /api/analyze-profiles
    Server->>DB: Transactionally persist task + queue payload
    Server-->>Client: 202 Accepted with taskId
    Worker->>DB: Claim due job with lease (SKIP LOCKED)
    Worker->>Scrapers: Retrieve candidate signals
    par Query supported public sources
        Scrapers->>Scrapers: GitHub / LeetCode / Substack / portfolio
    end
    Scrapers-->>Worker: Normalized candidate signals
    Worker->>Gemini: Synthesize evidence-grounded dossier
    Gemini-->>Worker: Candidate analysis draft
    Worker->>DB: Persist result and complete task
    Client->>Server: Poll GET /api/tasks/:id
    Server-->>Client: Current task status / completed result
    Client-->>Candidate: Render reviewed candidate dossier
```

---


### Durable Background Processing

Profile analysis and application generation are accepted asynchronously and executed by a separate worker process.

- **Transactional enqueue:** the task record and queue record are committed together in PostgreSQL.
- **Safe concurrent claims:** PostgreSQL row locks with `FOR UPDATE SKIP LOCKED` prevent two workers claiming the same available job.
- **Leases and heartbeats:** workers refresh leases while processing; abandoned jobs become eligible for recovery after lease expiry.
- **Bounded retries:** each job has a maximum attempt count and exponential retry delay; exhausted jobs move to a dead-letter state.
- **Owner-authorized replay:** an authenticated account can replay only its own dead-lettered task.
- **Idempotent side effects:** profile analysis writes are owner-keyed; application IDs are deterministic per task to prevent duplicate applications after worker crashes.
- **Graceful shutdown:** a worker stops claiming new jobs and finishes its active job before exiting.
- **Payload minimization:** queued inputs are removed from the queue row after successful completion; task results remain available to the account.
- **At-least-once execution:** a crash after a side effect but before acknowledgement can cause a retry. Handlers must remain idempotent; this is not an exactly-once guarantee.

The API and worker must use the same shared PostgreSQL `DATABASE_URL`. Embedded SQLite is local-only and deliberately refuses to accept background work because independent processes cannot safely share its in-memory connection.

### 3. Billing & Advisory Status

Customer-facing paid checkout is currently disabled. The payment backend has order, verification, webhook, and subscription safeguards under development, but there is no approved end-to-end sandbox release yet. Do not present paid plans as purchasable.

```mermaid
flowchart TD
    USER["User selects a paid plan"] --> BLOCK["Checkout remains disabled"]
    BLOCK --> NOCHARGE["No customer charge is initiated"]
    ADMIN["Engineering validation"] --> SANDBOX["Razorpay sandbox E2E still required"]
    SANDBOX --> APPROVAL["Explicit release approval required"]
    USER --> ADVISORY["Optional external Doodle booking link"]
```

### 4. Job Application State Machine

```mermaid
stateDiagram-v2
    [*] --> Prepared : Generate Application Package
    
    Prepared --> InReview : Candidate Inspects Resume & Pitch
    InReview --> Prepared : Refine Draft / Re-prompt
    
    InReview --> Applied : Candidate Submits to Employer
    
    Applied --> Screening : Recruiter Outreach Received
    Applied --> FollowUpDrip : No response after 3/7/14 days
    FollowUpDrip --> Applied : Recruiter Follow-up Dispatched via .ICS
    
    Screening --> TechnicalInterview : Pass Recruiter Screen
    TechnicalInterview --> OfferReceived : Pass Onsite / Coding Rounds
    
    OfferReceived --> Negotiating : Run 409A Equity & Salary Calculator
    Negotiating --> OfferAccepted : Counter-Offer Accepted
    Negotiating --> Archived : Offer Declined / Withdrawn
    
    Applied --> Rejected : Employer Rejection
    Rejected --> Archived : Archive Record
    OfferAccepted --> [*]
    Archived --> [*]
```

---

## ⚖️ Honest Comparison: OmniApply vs. Generic AI Prompting

| Capability | Generic ChatGPT / LLM Prompt | OmniApply AI Engine | Why It Matters |
|---|:---:|:---:|---|
| **Code Footprint Ingestion** | ❌ None (Manual copy-paste) | ✅ Direct GitHub API & repo analysis | Cites real commit histories, language breakdowns, and architecture. |
| **Hallucination Prevention** | ❌ High (Invented metrics & jobs) | ✅ Strict Grounding on public profiles | Prevents awkward interview situations where you cannot defend your resume. |
| **Platform Pitch Specialization** | ❌ Generic cover letter output | ✅ Wellfound, LinkedIn, Internshala, ATS | Tailors length, tone, and format to each platform's culture. |
| **ATS OCR Structure** | ⚠️ Often introduces tables/columns | ✅ Single-column resume formatting | Designed to be ATS-friendly; compatibility must be checked against each employer's system. |
| **Follow-up Timing** | ❌ None | ✅ 4-Stage Cadence + RFC 5545 `.ics` | Provides an `.ics` file that the user can choose to import into a calendar. |
| **Offer Negotiation Model** | ⚠️ Generic tips | ✅ Levels.fyi Percentiles + 409A Equity math | Evaluates tax, vesting cliffs, and startup dilution scenarios. |
| **Data Controls** | Depends on the provider | ✅ Account export and deletion endpoints | Export and deletion features exist; legal compliance and end-to-end deletion coverage still require independent validation. |

---

## 🌟 Key Core Capabilities

### 1. Real Signal Ingestion & Live Scrapers
- **GitHub REST API**: Queries public repositories, stars, language breakdowns, and recent activity.
- **LeetCode GraphQL API**: Extracts total solved count, global ranking, and category metrics (Algorithms, Database, Shell).
- **Substack RSS**: Parses published articles to analyze writing focus and domain expertise.
- **Resilient Fallback Mode**: All scrapers feature a strict 4-second timeout with deterministic parsing fallback to prevent UI blocking when third-party endpoints rate-limit requests.

### 2. ATS-Compliant Single-Column Resume & LaTeX Generator
- **Clean Single-Column Layout**: Strict avoidance of complex multi-column tables, text boxes, or embedded vector graphics that break legacy ATS OCR engines.
- **XYZ Formula Formatting**: Rewrites engineering bullet points using Google's XYZ formula: `Accomplished [X], measured by [Y], by doing [Z]`.
- **LaTeX Source Export**: One-click `.tex` export compatible with Overleaf and `pdflatex`.

### 3. Recruiter Follow-up Drip Sequencer & RFC 5545 .ICS Sync
- **Stage 1 (Day 3)**: Subtle value-add message sharing relevant open-source work or technical insights.
- **Stage 2 (Day 7)**: Direct recruiter check-in.
- **Stage 3 (Day 14)**: Project milestone and traction update.
- **Stage 4 (Day 21)**: Professional closeout note.
- **Calendar Reminders**: Generates downloadable `.ics` files that import directly into **Google Calendar, Apple Calendar, and Microsoft Outlook**.

### 4. Salary Negotiation & 409A Equity Valuation Calculator
- **Market Benchmarking**: Visualizes base salary, sign-on bonus, and equity against standard market percentiles.
- **Equity Modeling**: Calculates Year 1 Total Compensation vs. Recurring TC, factoring in 4-year vesting schedules and startup valuation scenarios (1x to 5x).
- **Custom Negotiation Scripts**: Generates diplomatic email drafts for competing offers, under-market compensation, or equity-to-base rebalancing.

### 5. Platform-Tailored Adapters
- **Wellfound (AngelList)**: Concise founder pitch (150–200 words) highlighting 0-to-1 build speed, technical ownership, and equity expectations.
- **LinkedIn InMail**: Compact 120-word recruiter note with bulleted achievements and a 300-character connection request template.
- **Internshala**: Formatted answers to platform screening prompts (e.g., "Why should you be hired for this internship?").
- **Application drafting**: Editable cover letters, resume drafts, and screening responses with candidate review required. Keyword overlap is not an ATS compatibility certification.

### 6. Billing & Advisory
- **Payment lifecycle**: Razorpay order verification, webhook handling, durable payment records, and subscription safeguards are under development and review. **Customer checkout is currently disabled**; do not treat paid plans as purchasable.
- **Advisory scheduling**: Doodle booking is an external scheduling link/configuration, not a verified native calendar reservation workflow.

### 7. Fail-Closed PostgreSQL & Local SQLite WASM Engine
- **Production Persistence**: Direct PostgreSQL integration (`DATABASE_URL`) with fail-closed security in production.
- **Local Development**: Embedded SQLite WASM supports local database-backed development and tests. Durable background jobs require shared PostgreSQL and a separate worker process.

---

## 📡 Comprehensive API Reference

### Profile Intelligence
- `POST /api/analyze-profiles` — Enqueue profile analysis; returns HTTP 202 and a task ID. Poll `GET /api/tasks/:id` for progress/result.
- `POST /api/scrapers/ping` — Test public profile URLs for GitHub, LeetCode, or Substack.
- `GET  /api/analysis` — Retrieve active candidate dossier.

### Application Generation & ATS
- `POST /api/generate-application` — Enqueue tailored application generation; returns HTTP 202 and a task ID.
- `POST /api/refine-draft` — Apply prompt transformations to drafted content.
- `POST /api/resume/latex` — Generate ATS-compliant LaTeX resume code.
- `POST /api/followup/generate` — Generate 4-stage recruiter follow-up sequence.
- `GET  /api/jobs/:id/ics` — Download RFC 5545 `.ics` follow-up reminder file.

### Background Tasks & Job Tracker
- `GET /api/tasks` — List your task telemetry.
- `GET /api/tasks/:id` — Retrieve task status and result.
- `POST /api/tasks/:id/retry` — Replay your own dead-lettered task.

### Job Tracker & Negotiation
- `GET    /api/jobs` — List all tracked job applications.
- `GET    /api/jobs/:id` — Retrieve full package for a specific job.
- `PATCH  /api/jobs/:id` — Update application package or notes.
- `PATCH  /api/jobs/:id/status` — Update application status.
- `PATCH  /api/jobs/:id/offer` — Update compensation & negotiation data.
- `DELETE /api/jobs/:id` — Remove job application record.

### Payments & Advisory
- `POST /api/razorpay/create-order` — Disabled behind a source-controlled release gate; not available for customer checkout.
- `POST /api/razorpay/verify-payment` — Payment verification path under review; paid checkout remains disabled.
- Doodle scheduling is an optional external link only; OmniApply does not provide advisory sessions or calendar synchronization.

### Authentication & Account Security
- `POST   /api/auth/register` — Create new account with CSPRNG OTP verification.
- `POST   /api/auth/verify-email` — Verify email code using constant-time cryptographic comparison.
- `POST   /api/auth/login` — Sign in with email and password.
- `GET    /api/auth/me` — Retrieve active session profile.
- `GET    /api/auth/export-data` — Export all user data as JSON.
- `DELETE /api/auth/account` — Permanent account and data deletion.

---

## 🛠️ Tech Stack & Security Model

```
+-------------------------------------------------------------------------+
|                               FRONTEND                                  |
|  React 19 • TypeScript 5 • Tailwind CSS v4 • Lucide Icons • Motion UI   |
+------------------------------------+------------------------------------+
                                     | (Vite & Fetch API)
+------------------------------------+------------------------------------+
|                               BACKEND                                   |
|   Express 4 • Node.js Runtime • TypeScript (tsx) • esbuild Bundler      |
+------------------------------------+------------------------------------+
         |                           |                           |
+--------+--------+         +--------+--------+         +--------+--------+
|    AI CORE      |         |    SECURITY     |         |   COMMERCE      |
| Google GenAI    |         | PBKDF2-HMAC-SHA512 (210k) |         | Razorpay API    |
| Gemini 2.5 Flash|         | HMAC-SHA256 JWT |         | External Doodle link |
| Grounding AST   |         | CSPRNG OTP      |         | Resend Email    |
+-----------------+         +-----------------+         +-----------------+
```

- **Password Hashing**: PBKDF2 with 100,000 iterations of SHA-512 and unique 16-byte cryptographic salts.
- **Session Tokens**: HMAC-SHA256 signed tokens with 7-day expirations and timing-safe verification.
- **Rate Limiting**: Sliding-window rate limiting on `/api/*` endpoints to protect against brute-force attempts.
- **Email Delivery**: Transactional email dispatch via Resend API with local development console fallback.

---

## 🚀 Local Development & Quickstart

### Prerequisites
- **Node.js**: 22.x (matches CI)
- **npm**: 9.x or higher

### Quickstart Steps

1. **Clone the repository:**
   ```bash
   git clone https://github.com/721189/OmniApply-Agent.git
   cd OmniApply-Agent
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Configure your keys in `.env`:
   ```env
   # Core AI
   GEMINI_API_KEY=your_gemini_api_key_here

   # Session Security
   JWT_SECRET=your_random_64_character_secret_here

   # Required for asynchronous profile/application tasks: shared PostgreSQL
   DATABASE_URL=postgresql://user:password@host/dbname?sslmode=require
   JOB_POLL_INTERVAL_MS=1000
   JOB_LEASE_SECONDS=90

   # Optional short-lived runner mode (e.g. GitHub Actions)
   WORKER_MAX_JOBS=10
   WORKER_EXIT_WHEN_IDLE=true

   # Commerce & Payments (checkout remains disabled until provider sandbox E2E validation)
   RAZORPAY_KEY_ID=rzp_test_your_key_id
   RAZORPAY_KEY_SECRET=your_key_secret

   # Transactional Email (Optional for local testing; OTP logged to console in dev)
   RESEND_API_KEY=re_your_resend_api_key
   ```

4. **Start the local API and worker against the same PostgreSQL database:**
   ```bash
   npm run dev
   ```
   In a second terminal, run `npm run worker:dev`. Open `http://localhost:3000`. Both processes must share the same PostgreSQL URL. Do not run the dedicated worker against embedded SQLite.

5. **Run test suite:**
   ```bash
   npm test
   ```

6. **Build and run production services:**
   ```bash
   npm run build
   npm start
   ```
   Configure a separate background worker with start command `npm run worker`. Both services must share the same PostgreSQL `DATABASE_URL`, AI provider secrets, and job lease/poll settings. The worker needs no public HTTP port. For a bounded scheduled runner, build with `npm run build:worker`, set `WORKER_MAX_JOBS=10` and `WORKER_EXIT_WHEN_IDLE=true`, then run `npm run worker`.

---

## Licensing

No license file is currently published in this repository. The MIT badge and any implication of open-source reuse have therefore been removed. Until the owner publishes an explicit license, no permission to copy, modify, redistribute, or commercially reuse the source code should be assumed. A commercial or dual-licensing model should be selected and reviewed before external distribution.

## 💡 Honest Disclosures & Operational Constraints

1. **Evidence-aware drafting**: Structured skills and project details are derived from successfully retrieved source data. When evidence is missing, the product leaves sections blank or requests candidate input. AI-generated narrative is a draft and must be reviewed; no ATS score or hiring outcome is guaranteed.
2. **Human-in-the-Loop Required**: Always review generated cover notes, resume bullets, and salary parameters before submitting applications.
3. **No Unattended Auto-Applying**: OmniApply AI is a drafting and preparation engine. It does not perform automated browser clicks on third-party job portals, keeping your accounts fully compliant with platform terms of service.
4. **Third-Party API Rate Limits**: Public scrapers (GitHub, LeetCode, Substack) are subject to external rate limits. If rate limits are encountered, the engine gracefully falls back to structured template baselines.
5. **Data Ownership**: You retain full ownership of your data. You can export or permanently delete your account and records at any time from **Settings → Data Privacy**.

---

<div align="center">
  <sub>OmniApply AI — Career Application Workspace</sub>
</div>
