# Backend development report

24 November 2026. Workspace: `C:\remote-saas`. The backend is a functioning local recruitment implementation with 100 documented REST operations. **The complete original specification remains partially implemented.** Detailed phase-by-phase gaps are in [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md).

## Delivered modules

| Area                    | Working implementation                                                                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foundation              | Express 5, strict TypeScript, PostgreSQL, Prisma 6, Zod 4, Pino logging, secure headers, request IDs, error responses, restricted CORS, rate limits, health and Swagger                                                                                             |
| Accounts                | Candidate/recruiter registration, email verification, bcrypt hashing, JWT sessions, refresh rotation/replay revocation, reset/change password, logout/all, session listing/revocation, suspension and deactivation                                                  |
| Companies and teams     | Recruiter professional profile, resumable onboarding, company creation/public approved projection, owner membership, email-bound single-use team invitations, owner-controlled non-owner permissions, manual recruiter/company review history                       |
| Taxonomy and jobs       | Normalized skills/aliases, categories, required/preferred joins, drafts, membership/verification/plan-gated publication, editing, pause/close/archive, expiry, parameterized PostgreSQL full-text and skill filters                                                 |
| Candidates and resumes  | Manual profile, confirmed skills, histories/education/projects, private defaults, explicit discovery, PDF signature/size/page/text checks, immutable private files, authorized download and unreferenced deletion                                                   |
| Applications and ATS    | Explicit consent, screening types/options, resume ownership, candidate/job uniqueness, concurrent idempotency, immutable job/screening/letter/resume snapshots, application history, human status transitions and private company notes                             |
| Matching and discovery  | Shared deterministic weighted calculation, optional-dimension redistribution, separate geographical/work-authorization unknowns, skill gaps, versioned persisted results, bounded opted-in discovery for authorized published jobs, candidate invitations           |
| Local AI                | Existing Ollama provider, structured schemas, evidence checks, bounded PostgreSQL queue/leases/recovery/retries, usage reservation, editable job/company/message/screening drafts, resume analysis, cover drafts and normal-search execution of interpreted filters |
| Communication           | Application-linked conversations, real Socket.IO, persisted UUID-idempotent messages, current membership checks, cursor history, client-confirmed delivery/read, typing/presence, durable outbox and notification inbox                                             |
| Interviews              | Shortlisted-applicant proposals, UTC time with IANA timezone, duration/HTTPS URL validation, candidate confirmation/reschedule request and notifications                                                                                                            |
| SaaS and administration | Database-defined mock plans, company job limits and shared monthly AI/invitation quotas, user usage, actual count dashboards, user/company review, basic taxonomy controls, reports, audited reported-item evidence and audit metadata                              |
| Preferences and workers | Saved jobs/searches, company follows, first-publication alerts, hourly aggregated saved-search alerts, periodic expiration, expired-credential and outbox cleanup                                                                                                   |

No frontend changes, external scraping, LinkedIn OAuth, Gmail OAuth, MongoDB, Redis, Docker or paid AI dependencies were introduced. No messages were sent through external user accounts. Local account email uses private mock files; SMTP support is available for an existing Mailpit installation.

## Database and demonstration records

PostgreSQL connectivity was checked before dependent business modules were added. `remote_saas` did not exist and was created. Five additive Prisma migrations were applied successfully; no database or migration history was reset or deleted.

The schema has 39 Prisma models. Central relationships are User → role profiles/sessions/resumes; Company → memberships/jobs/verifications/subscriptions; canonical Skill → candidate and job skill joins; Job → applications/matches/invitations; Application → selected resume/history/private notes/interviews/conversation; Conversation → messages → recipient receipts. Account tokens, queues, usage counters, notifications, outbox events, saved preferences and reports support these flows. See the [full model table and ER diagram](database.md).

The seed was executed successfully and repeated successfully to check idempotency. Actual development records include 31 accounts (one administrator, ten recruiters, twenty candidates), five companies, thirty jobs, 112 skills, 27 categories and ten applications. It also creates private fictional PDF resumes, matches, cover drafts, invitations, conversations, messages, notifications and four mock plans. Job data includes drafts, published, closed and expired records; remote/hybrid/onsite work; worldwide/restricted eligibility; and USD/INR/EUR salary examples.

The ignored `.env` contains the requested local database credentials and cryptographically generated JWT/seed secrets. `.env.example` contains placeholders. Local credentials and secrets are absent from source documentation. The repository was initially empty, so there were no old Gmail/LinkedIn integrations or existing backend logic to disable or preserve.

## API and event contracts

[The generated endpoint inventory](api-endpoints.md) lists all 100 implemented operations and exact paths. Swagger is available at `http://localhost:5000/docs`; `/openapi.json` exposes the runtime OpenAPI 3.1 contract. Checked-in JSON and YAML 1.2-compatible contract files are generated by `npm.cmd run docs:generate`. Core body schemas are derived from the same Zod definitions used by routes; administrative and auxiliary operations have documented bounded body contracts.

Major route groups are `/auth`, `/recruiters`, `/companies`, `/company-invitations`, `/skills`, `/categories`, `/jobs`, `/candidates`, `/resumes`, `/applications`, `/matches`, `/invitations`, `/conversations`, `/interviews`, `/ai`, `/cover-letters`, `/notifications`, `/saved-searches`, `/subscriptions`, `/analytics`, `/reports` and `/admin`. All use `/api/v1`.

Implemented Socket.IO inputs are conversation join/leave, message send/delivered/read, typing start/stop and presence update. Outputs include persisted messages/acknowledgements/receipts, typing/presence, notifications, applications, invitations, interviews, company verification, publication/follow alerts, saved-search matches and completed AI tasks. [The socket contract](socket-events.md) distinguishes persistence acknowledgements, dispatcher attempts and actual client receipts. The originally requested `conversation:updated` and `match:completed` events remain unimplemented.

## Matching and AI behavior

Required skills, preferred skills, experience, preferences and comparable salary receive default weights 40/10/20/10/5. Environment settings can change them. Unknown optional dimensions are excluded and the remainder normalized to 100. Location/work authorization is reported separately as eligible, ineligible or unknown. The score is relevance, not hiring probability; it cannot reject or hire. Names, photos and protected attributes are absent from the calculation. Results are calculated on request and versioned in PostgreSQL; semantic embeddings and automatic recalculation are not implemented.

AI output first passes structured Zod validation. Extracted skills and resume facts then require exact source evidence. Canonical aliases preserve distinctions such as Java versus JavaScript and React versus React Native. Resume dates cannot create invented experience. Cover letters are rendered from AI-selected confirmed skills and verified summary quotes, avoiding unrestricted model-authored candidate achievements. Generated job/company/message prose and screening suggestions still require human review; factual completeness, real-world truth and absence of discrimination are not guaranteed.

Model calls use the existing local `llama3.2:3b`, temperature zero, timeouts, bounded retries and a single database-coordinated active lease. A fencing token prevents a recovered old worker from overwriting a newer result. AI never sends messages, publishes jobs, submits applications or changes hiring decisions. Manual recruitment remains available when AI fails.

## Checks actually executed

| Check                                  | Actual result                                                                                             |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `npm.cmd run db:setup`                 | Passed; existing database preserved on repeat                                                             |
| `npm.cmd run db:generate`              | Passed using Prisma 6.19.3                                                                                |
| `npm.cmd run db:migrate`               | Passed; five additive migrations applied                                                                  |
| `npm.cmd run demo:seed`                | Passed, including repeat execution preserving existing records                                            |
| `npm.cmd run typecheck`                | Passed                                                                                                    |
| `npm.cmd run lint`                     | Passed                                                                                                    |
| `npm.cmd run format:check`             | Passed                                                                                                    |
| `npm.cmd run build`                    | Passed                                                                                                    |
| `npm.cmd test`                         | 9 unit tests passed                                                                                       |
| `npm.cmd run test:integration`         | 21 PostgreSQL integration tests passed                                                                    |
| `npm.cmd run test:e2e`                 | 1 full HTTP/Socket.IO recruitment-journey test passed                                                     |
| `npm.cmd run ai:check`                 | Live installed model returned exactly React and Node.js after source validation                           |
| `npm.cmd run ai:smoke`                 | Live job-description, resume-analysis and cover-letter checks passed schema/evidence validation           |
| `npm.cmd audit --audit-level=moderate` | Zero vulnerabilities reported                                                                             |
| Compiled `npm.cmd start`               | Started successfully on localhost port 5000                                                               |
| `npm.cmd run worker`                   | Started successfully and connected to PostgreSQL                                                          |
| HTTP smoke requests                    | `/health`, `/health/ready`, `/docs/`, `/openapi.json` all returned 200; contract contained 100 operations |
| Seeded skill filtering                 | Node.js + PostgreSQL match-all returned 3 jobs; WordPress + PHP match-all returned 3 jobs                 |

Total automated regular tests: **31 passed**. Integration/end-to-end runs use a separate test database and uniquely named migrated schemas, never a development reset. Regular tests mock model output while exercising real authorization, database transactions, PDF parsing, HTTP and sockets. Live AI checks use fictional data and test only the listed task kinds; the entire acceptance journey was not executed with every model call live.

Tests cover role escalation prevention, token reuse, CSRF/rotation/replay revocation, unpublished jobs, pre-verification publication denial, cross-company/viewer controls, private resume access, PDF rejection, discovery privacy, hallucinated skills/evidence, malformed/injected AI output, unavailable AI fallback, team invitation email binding/single use/revocation, saved search/follow/report scoping, alert deduplication, concurrent vacancy/usage limits, source-grounded search numbers, abandoned task recovery/single claims, completed mock processing and job expiry. The end-to-end test adds reviewed AI profile import, owned PDF submission, consent/questions, concurrent application idempotency, private notes, immutable snapshots, authorized resume download, socket membership, persisted/deduplicated messages, read receipts, logged-out socket disconnection, audited report evidence, interview confirmation and actual dashboards.

Earlier failures were found and corrected: advisory-lock void deserialization, old PDF parser compatibility, unrelated-candidate resource status handling, overly broad root-router middleware, initial empty model extraction, incomplete resume evidence quotes and cover-letter job-context leakage into candidate evidence. Final claims above refer to successful subsequent executions.

## Security safeguards and practical limits

Password hashing, signed short-lived access tokens, database-checked sessions, hashed rotating refresh credentials, explicit email verification, strict input contracts, company/resource authorization, consent snapshots, private random file keys, upload bounds, safe SQL, CSRF/CORS, request/message limits and targeted audit records are implemented. Logs omit secrets and private content. Administrators cannot freely browse private resumes or conversations; reported-message evidence is narrowly scoped and audited.

This is a local implementation, not a production-readiness certification. Outstanding security/privacy work includes parser process isolation/scanning, configurable retention and full data erasure, private attachment abuse controls, complete moderation history and operational load testing. Deactivation immediately revokes access and removes future discovery but retains application/resume/chat history under the documented local retention behavior. Matching/alerts use bounded pools, AI failure consumes reserved quota, and multi-instance Socket.IO requires shared infrastructure. Detailed limitations and remaining feature requirements are in the [status file](../IMPLEMENTATION_STATUS.md).

## Exact local startup and seed instructions

The server and worker were started and left running after the startup checks. If starting them again, stop those processes first to avoid a port conflict. For normal future sessions:

```powershell
Set-Location C:\remote-saas\backend
npm.cmd install
npm.cmd run db:setup
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run demo:seed
npm.cmd run dev
```

In a second terminal:

```powershell
Set-Location C:\remote-saas\backend
npm.cmd run worker
```

Use `npm.cmd run build` followed by `npm.cmd start` for the compiled API. Ollama and PostgreSQL must be running. Read `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` and `SEED_DEMO_PASSWORD` from the ignored `.env` locally. Demo emails are `recruiter1@example.test` through `recruiter10@example.test` and `candidate1@example.test` through `candidate20@example.test`. Passwords are never printed by seeding or copied into the report.

## Demonstration workflow

1. Open Swagger and log in with a demo recruiter; authorize using its bearer token.
2. Inspect onboarding and the owned company's jobs; create a new draft if its plan allows another published vacancy.
3. Queue a job-description task and poll its owner-only result. Review it and explicitly create/publish the vacancy with approved skill IDs.
4. Register/verify a new candidate, or log in with a fictional seeded candidate. Upload a text PDF and queue analysis.
5. Review/correct the draft; explicitly update the candidate profile and enable discovery/open-to-work.
6. Check candidate recommendations and recruiter discovery for the published vacancy. Optionally invite the candidate; acceptance does not apply automatically.
7. Generate or manually write a cover letter. Submit with an owned resume, typed screening answers and affirmative consent.
8. Read the authorized application and submitted resume as recruiter. Open its conversation; exchange messages via HTTP or the documented Socket.IO client events.
9. Shortlist, schedule an interview, confirm as candidate, and inspect notifications and dashboards.
10. Inspect platform metrics/reports as administrator. Stop Ollama temporarily and confirm that normal manual job search, applications and messages remain independent of it.

The automated end-to-end test is a repeatable version of the central journey. Additional original requirements remain explicitly tracked rather than represented by misleading placeholder success responses.
