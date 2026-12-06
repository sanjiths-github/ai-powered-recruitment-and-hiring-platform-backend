# Independent recruitment backend

A working local recruitment API connecting candidates with registered companies. Express, TypeScript, PostgreSQL, Prisma, Socket.IO and the existing Ollama `llama3.2:3b` model run without paid services, Redis or Docker. The recruiter frontend now includes Company, Jobs and Applicants modules; see [Applicants implementation](../frontend/docs/APPLICANTS_MODULE.md) for current scope, authorization, analysis provenance and verification limits.

The primary recruitment journey works and is tested. This is **not the entire requested product specification**: see [implementation status](IMPLEMENTATION_STATUS.md) for the exact remaining work and [development report](docs/development-report.md) for verification results.

## Start on this Windows computer

The ignored `backend/.env` already contains the supplied local database connection, a random JWT secret, and generated seed passwords. Do not share or commit that file. The database credentials supplied for this project are for local development only.

Run these commands from PowerShell:

```powershell
Set-Location C:\remote-saas\backend
npm.cmd install
npm.cmd run db:setup
npm.cmd run db:generate
npm.cmd run db:migrate
npm.cmd run demo:seed
npm.cmd run dev
```

Development startup now runs the API and queue worker together. For intentionally separate services, use `npm.cmd run dev:api` and `npm.cmd run dev:worker`. Compiled/production startup still requires a separately managed worker.

`npm.cmd` works even when Windows execution policy blocks `npm.ps1`. All package scripts also support ordinary `npm run ...` where that policy permits it. Keep the existing PostgreSQL and Ollama services running. Do not reinstall Ollama or download another model.

The API binds to `127.0.0.1:5000`. Swagger is at <http://localhost:5000/docs>, the JSON contract at <http://localhost:5000/openapi.json>, liveness at `/health`, and database readiness at `/health/ready`. The separate worker performs AI processing, hourly saved-search alerts, job expiration and credential cleanup. The API process delivers the durable event outbox and also expires jobs every 15 minutes.

For a compiled server:

```powershell
npm.cmd run build
npm.cmd start
```

`npm run worker` uses TSX; a production deployment would package its compiled entry point separately. This delivery targets the requested local environment.

## Accounts and demonstration data

The repeatable seed preserves existing records. It creates 5 fictional companies, 10 recruiters, 20 candidates, 30 jobs, 112 skills, 27 categories, applications, exact PDF resume versions, matches, invitation examples, editable letters, conversations, messages, notifications, and four mock plans. All demo identities use reserved `example.test` addresses.

| Account       | Email                                                        | Password setting in local `.env` |
| ------------- | ------------------------------------------------------------ | -------------------------------- |
| Administrator | Value of `SEED_ADMIN_EMAIL`                                  | `SEED_ADMIN_PASSWORD`            |
| Recruiter     | `recruiter1@example.test` through `recruiter10@example.test` | `SEED_DEMO_PASSWORD`             |
| Candidate     | `candidate1@example.test` through `candidate20@example.test` | `SEED_DEMO_PASSWORD`             |

Read the seed settings locally in your editor. Passwords are deliberately absent from this documentation. Reseeding does not change passwords on existing accounts. Use the password-reset API or change the seed configuration before creating a fresh demo account.

## Structure and architecture

```text
prisma/           Relational schema, five additive migrations, taxonomy and demo seed
src/config/       Validated environment, connection pool and runtime OpenAPI
src/middleware/   Authentication, role and company access, validation, errors
src/modules/      Recruitment business modules and their HTTP contracts
src/infrastructure/  Private file storage, email and durable notification writes
src/sockets/      Authenticated Socket.IO transport
src/workers/      AI polling, outbox, expiration, saved-search alerts and cleanup
scripts/          Database setup, isolated tests, model check and documentation export
fixtures/         Fictional PDF generation
tests/            Unit, PostgreSQL integration and HTTP/Socket.IO journey tests
docs/             Architecture, relationships, API inventory and development report
storage/          Ignored private uploads and local mock emails
```

Related modules are consolidated rather than represented by empty directories. Core auth, jobs, applications, candidate profiles, matching, messaging, resume storage and AI business operations have service boundaries. Small administrative and preference handlers currently contain their short database operations directly; further extraction is recorded in the backlog.

See [architecture and flow diagrams](docs/architecture.md), [database relationships](docs/database.md), [AI integration](docs/ai-integration.md), [socket events](docs/socket-events.md), and [all 100 implemented API operations](docs/api-endpoints.md).

## Authentication and onboarding

Register via `POST /api/v1/auth/register/candidate` or `/recruiter` with `name`, `email`, and a password of 12–72 UTF-8 bytes. The common `/auth/register` also accepts `role`. Public registration cannot create administrators.

With `EMAIL_PROVIDER=mock`, verification/reset/team-invitation messages are private JSON files in `storage/mail`. Read the token from the appropriate local email and submit it to `/auth/verify-email`. Tokens are single-use hashes in PostgreSQL. For Mailpit, start an existing Mailpit binary in another terminal and set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`. Inspect its web inbox on port 8025. No Gmail integration is involved. Mailpit itself is optional and was not installed by this implementation.

Login returns a short-lived bearer access token and a session-bound CSRF token; the refresh token is an HttpOnly, SameSite=Strict cookie. All resource APIs require `Authorization: Bearer ...`. Refresh additionally requires the exact configured frontend `Origin` and `X-CSRF-Token`. Rotation consumes the old refresh hash; replay revokes the session. Logout, password reset, password change and suspension invalidate database-backed sessions. Production cookies are Secure; local HTTP cookies are not.

Recruiters confirm `/recruiters/me`, create `/companies`, and request `/companies/:id/verification`. Administrators independently approve the recruiter and verify the company. Onboarding status derives from persisted records. Draft creation is allowed while review is pending; publication, discovery and candidate invitations require verified email, an approved completed recruiter profile, verified company membership and applicable entitlements.

Owners can email invitations to other recruiters and edit non-owner memberships. Invitation acceptance checks the verified account's email, expiration and single-use token. Matching email domains grant no access. Owners cannot accidentally remove themselves through the membership update endpoint.

## Jobs, search and matching

Use `/skills?q=...` for autocomplete and `/categories` for categories. Canonical skill IDs join both profiles and job requirements. `nodejs` resolves to Node.js; `postgres` resolves to PostgreSQL. Java remains distinct from JavaScript; React remains distinct from React Native. Jobs separately identify required and preferred skills.

Create a job draft, review it, then call `PATCH /jobs/:id/status` with `PUBLISHED`. Editing uses `PUT /jobs/:id` with the complete job contract and is allowed for drafts or paused jobs. Company membership and active-plan publication limits are checked inside serializable transactions. Expired, closed, paused and unverified-company jobs cannot accept applications.

Examples:

```text
GET /api/v1/jobs?skills=node-js,postgresql&skillMatch=all
GET /api/v1/jobs?skills=wordpress,php&workMode=REMOTE
GET /api/v1/jobs?q=backend&country=IN&sort=closing&page=1&limit=20
GET /api/v1/jobs?minimumSalary=1500&currency=USD&salaryPeriod=MONTHLY
```

Search uses parameterized PostgreSQL full-text queries, a GIN expression index and relational skill indexes. Only published, unexpired jobs from verified companies are public. Salary filtering and sorting require both currency and period; hidden salaries are excluded. Public results redact hidden salary numbers. Saved searches can opt into hourly aggregated alerts; company follows notify on first publication.

Matching weights default to 40 required skills, 10 preferred skills, 20 experience, 10 preferences, 5 salary. They are configurable via `MATCH_*_WEIGHT` environment settings. Unavailable dimensions are removed and remaining weights normalized to 100. Semantics are not enabled. Eligibility is separate from relevance: missing country or work-authorization facts return `UNKNOWN`. Protected characteristics, names and photographs are not scoring inputs. Scores never automatically reject an application.

`/matches/jobs` recommends jobs to the current candidate. `/matches/jobs/:id/candidates` requires an eligible recruiter and a published company vacancy. Candidate profiles start private; candidates explicitly opt into `VERIFIED_RECRUITERS` and open-to-work visibility. Discovery returns a professional projection, never email, phone, account credentials, private application history or resume files. Results are recalculated on request, versioned and persisted, with a bounded pool of 500 records.

## Resumes, AI and direct applications

Upload one PDF in multipart field `file` to `/resumes`. Every upload is a separate immutable resume version. Size, extension, MIME, signature, page count and extractable text are validated. Scanned PDFs return `OCR_REQUIRED`; encrypted/corrupt files return `PDF_UNREADABLE`. Files use randomized private keys; storage is never served as static content. Recruiters can download only a resume version actually submitted to an authorized company application.

Queue `/ai/tasks` with a supported `kind`; a worker returns structured output through owner-only `/ai/tasks/:id`. The AI integration guide lists every kind and explains source checks. AI tasks never publish, submit, send, hire or reject. Resume output remains a draft; explicitly update `/candidates/me` with approved fields. You can correct fields individually in your frontend before sending the confirmed profile contract.

Submit `/applications` with a published job, your selected resume, finalized cover letter, typed screening answers and `consent: true`. The application transaction preserves the job requirements, screening definitions, answer values, cover letter and exact referenced resume version. Duplicate candidate/job submissions return the existing record. A conversation and recruiter notifications are created in that same transaction. Candidate withdrawal and recruiter status transitions maintain history. Private recruiter notes have separate recruiter-only endpoints.

Candidates can apply manually and chat when Ollama is down. AI cover letters use model-selected confirmed skills and exact summary quotes in controlled prose, making factual validation tractable. Generated descriptions, company text and message drafts still require human editorial review.

## Messaging, interviews and administration

Conversation participants are the applicant and current active company members. Viewers can read; only writable memberships can send. HTTP and Socket.IO enforce the same services. Message UUID idempotency keys prevent reconnect duplicates; PostgreSQL history supports cursor recovery. Acknowledgements distinguish persisted messages from client-confirmed delivery/read receipts. Real-time events use a durable transactional outbox, and persistent notifications remain available if clients are offline.

Recruiters can schedule UTC interviews with an IANA display timezone and an HTTPS meeting URL for shortlisted applicants. Candidates confirm or request rescheduling. There is no calendar-provider dependency.

Administrator APIs review companies/recruiters, suspend accounts, manage basic taxonomy, assign mock plans, inspect task metadata/audit records, and aggregate actual platform counts. Administrators do not automatically receive private chats or resumes. A reported message can be inspected through a narrowly scoped evidence route that records an audit event.

Mock plans enforce active company vacancies and monthly candidate/company AI usage and company invitations. Shared company counters prevent team members from each consuming a separate allowance. No payment processor or real money is involved. Existing messages are available independently of subscription state.

## Verification commands

```powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd run build
npm.cmd test
npm.cmd run test:integration
npm.cmd run test:e2e
npm.cmd run ai:check
npm.cmd run ai:smoke
npm.cmd run docs:generate
```

Integration and end-to-end scripts require `TEST_DATABASE_URL` pointing to a separate localhost `remote_saas_test` database. The scripts reject the primary database, create the test database only if missing, and migrate a fresh uniquely named schema per invocation. They never truncate/reset the development database. Test schemas and fictional records remain for inspection; manual cleanup is outside these commands. Regular tests mock the model boundary. `ai:check` is the optional live model test and must return exactly React and Node.js for the supplied extraction sentence.

## Security and retention

Passwords use bcrypt cost 12. Access JWTs pin algorithm, issuer and audience. Request bodies use strict Zod contracts. CORS is restricted, refresh is CSRF protected, requests and messages are rate limited, SQL is parameterized, and company/resource access is checked server-side. Logs contain request IDs, status and timing; they omit query strings, bearer credentials, cookies, resumes, messages and AI source material.

`DELETE /users/me` deactivates the account, revokes sessions, hides discovery, disables memberships, and clears/cancels AI task data. It is not a complete personal-data erasure implementation. Referenced resumes and application/chat history are retained indefinitely in this local development build; an organization-specific retention/erasure policy and retention worker must be implemented before handling real recruitment data. Expired credentials are cleaned daily and dispatched outbox rows after seven days. Mock mail files and old test schemas require explicit local cleanup.

## Troubleshooting

- PostgreSQL unavailable: check the Windows PostgreSQL service, port 5432 and the ignored `.env`. `db:setup` creates a missing local database; it never resets one.
- Migration errors on a pre-existing populated schema: inspect it and establish a reviewed Prisma baseline. Do not run `migrate reset` against development data.
- `npm.ps1` blocked: use `npm.cmd` as shown above.
- AI tasks stay pending: start `npm.cmd run worker` in the second terminal. Check `npm.cmd run ai:check`; the model must already exist in Ollama. Failed tasks expose safe codes; normal recruitment remains available.
- Refresh rejected: send the current cookie, the current CSRF token, and the exact `FRONTEND_URL` as Origin. After replay detection, sign in again.
- Publication rejected: check onboarding, recruiter approval, company verification, membership role, future deadline, and active-vacancy quota.
- PDF rejected: export an unencrypted text PDF. OCR and DOCX are not supported.
- Nothing visible in discovery: candidates must explicitly enable visibility, open-to-work status, verify email, and share at least one relevant skill. Recruiter discovery requires a published authorized vacancy.

Implementation references: [Prisma 6 migration documentation](https://www.prisma.io/docs/orm/v6/prisma-migrate/getting-started) and [Ollama structured outputs](https://ollama.com/blog/structured-outputs).
