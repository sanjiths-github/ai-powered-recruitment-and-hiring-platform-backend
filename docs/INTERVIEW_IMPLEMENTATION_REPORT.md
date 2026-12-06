# Interview implementation and verification report

Date: November 30, 2026 (Asia/Kolkata).

## Delivered functionality

| Area | Implementation | Where to use it |
| --- | --- | --- |
| Interview management | Real database statistics, month/week/list calendar, date/search/status/response filters, recruiter scopes, sorting, pagination, detail/history and lifecycle actions | Recruiter → Interviews |
| Scheduling | Authorized shortlisted applicants, immutable registered candidate email, actual company panel, IANA dates, duration, round/provider, instructions/documents, explicit review before saving, idempotency | Schedule Interview dialog |
| Calendar connections | Per-recruiter/company Google OAuth, writable calendar selection, explicit manager delegation, opt-in busy-range sharing, disconnect and reconnect | Settings → Integrations |
| Google Meet/events | Stable event/conference identifiers, asynchronous Meet completion, actual returned URLs, revision-fenced queue, retries, ETag patching, cancellation and periodic reconciliation | Interview Details / background worker |
| Collaboration | Shared company interview visibility with read-only viewer restrictions; organizer-specific calendar editing; private notes and individual panel feedback | Details, Notes, Feedback, History |
| Scorecards | Five configurable criteria, weights totaling 100%, evidence required for assessed ratings, Not Assessed and coverage distinct from zero; weights frozen after first feedback | Feedback |
| Candidate portal | Own interview list/details, accept/decline/reschedule request, confirmed join link, ICS, own application/resume and authorized private messaging | My Interviews |
| AI preparation | Ten recruiter tasks and two independent candidate practice tasks, reviewed source grounding, difficulty override, timed agenda, editable/removable questions and single-question regeneration | AI Prep / expanded preparation page |
| Messaging | Existing application-linked private conversations retained; validated WebP/DOCX added; multi-file/drop/paste uploads, real progress, upload retry, attachment-only messages, replies, authenticated image/PDF previews and downloads | Private Messages / submitted resume viewer |
| Notifications/email | Durable revision-bound reminders and authorized real-time invalidation; separate Calendar request status and optional branded SMTP status; reschedule/cancel emails and explicit failed-email retry | Details / notifications / Mailpit |

No hardcoded team/candidate business information, invented Meet links or fake API success responses were added. Fictional fixtures are confined to automated tests/audit scripts.

## Google errors diagnosed and corrected

The configured Express callback is `http://localhost:5000/api/v1/integrations/google/callback`. Google Cloud Console was observed showing this exact URI on the supplied existing Web client and reporting **OAuth client saved**. The subsequent user report changed to **403 access_denied / app has not completed verification**, which is a separate audience restriction.

The Audience page was inspected: **External**, **Testing**, **zero test users**. The connecting account `sanjith@connectrader.io` was then added and saved. The Console was observed showing **1 user (1 test, 0 other)** and that exact account in the test-user table. This permits the account to reach consent; it does not itself grant Calendar access. The user must start a fresh connection and review/complete consent. A successful live token exchange has not yet been confirmed.

Integrations now shows the running backend's public client/callback details, copy action, Google Console link and distinct guidance for redirect mismatch versus test-user access. Secrets remain backend-only. The existing OAuth project was reused.

## Security and correctness fixes

- Found and corrected a PostgreSQL raw-query timezone conversion bug that could miss panel interview overlaps. Explicit UTC comparisons and serializable transaction retries now pass both sequential and simultaneous booking tests.
- Rescheduling probes the event's original calendar and excludes the interview itself from busy detection. Other unshared/unconnected calendars remain explicitly UNKNOWN.
- Availability queries require an authorized application and active company panel. Cross-workspace conflict checks expose suggested slots only, not another company's interview records.
- Meet synchronization never fabricates a link. Retrying an already current provider event does not insert again or resend invitations. Cancelled provider events invalidate pending local reminders.
- Credential ciphertext is bound to recruiter/company context. State is expiring, browser-bound, session-bound and single-use; wrong/expired/replayed requests fail before token exchange.
- Current company membership and organizer/delegation authorization are enforced on the backend. Suspension is effective against previously issued platform tokens.
- Interview visibility does not confer conversation access. Candidate projections exclude recruiter-only assessment/preparation data; candidate practice does not load actual interviewer questions/answers/feedback.
- Reply targets must be visible in the same conversation/epoch. Attachments retain uploader, participant and epoch authorization. Same-content message retries retain their client idempotency key.
- DOCX validation checks bounded package contents and rejects unrelated ZIPs, macro/embedded-active packages and oversized entries. It is not antivirus scanning.
- Email delivery is tracked truthfully: mock inbox delivery differs from SMTP acceptance; neither Calendar request acceptance nor SMTP acceptance proves delivery to a real Gmail inbox.

## Backend and PostgreSQL

Reused Express, PostgreSQL, Prisma, existing membership/authentication, file storage, Socket.IO, AI queue/cache and mail services. Dependencies added: Google APIs/auth client, timezone support and bounded DOCX ZIP inspection.

Additive migrations:

1. `202611300001_interview_management`: interview metadata, provider/organizer/synchronization fields, Google connections/state, panel, revisions/history, private notes, feedback, preparation, reminders and durable calendar tasks.
2. `202611300002_interview_legacy_and_preferences`: safe known-relationship legacy backfill, selected connection preferences and scorecard weights. Missing legacy ownership is not guessed.
3. `202611300003_message_replies`: optional reply reference; existing messages and records preserved.

All were deployed without resetting or deleting the main PostgreSQL data. The isolated test runner creates a distinct schema in `remote_saas_test`, never truncates the primary database.

Generated Swagger now documents **202 total platform operations**, including the new interview/Google/preparation operations. This total includes pre-existing APIs. See [Calendar integration](GOOGLE_CALENDAR_INTEGRATION.md) for the interview endpoint inventory and policies, and `/docs` on the running backend for the runtime reference.

## AI architecture and performance

Reused the centralized local Ollama integration and `interview` task family. The installed `llama3.2:3b` fits the development environment; no uninstalled larger model is assumed available. Task-family model overrides remain configurable through `OLLAMA_TASK_MODELS`.

Ten recruiter tasks: briefing, questions, skill evidence gaps, difficulty, agenda, practical assessment, documented-answer follow-up, feedback summary, same-role evidence comparison and communication drafting. Two candidate tasks: independent job-skill practice and improvement of the candidate's own practice answer.

Actual professional snapshots, submitted resume evidence and application job requirements ground the source. Structured evidence selection and reviewed role-specific question banks reduce fabricated factual assertions. Deterministic code performs scoring and time allocation. Human review is required; AI never hires/rejects, sends drafts automatically, records interviews or executes candidate code.

On-demand generation, existing source/user/company cache keys, bounded contexts/retries/timeouts and separate calendar/reminder processing limit resource contention. Authorized panel calendar probes run concurrently. The recorded live twelve-task audit passed against the local model; its timings include warm/cache effects and are not a production benchmark.

## Actual verification results

| Check | Result |
| --- | --- |
| Backend TypeScript and production build | Passed |
| Backend ESLint | Passed |
| Backend unit tests | **28 / 28 passed** |
| PostgreSQL/HTTP integration tests | **75 / 75 passed**, 10 files, final run 59.91 seconds |
| Existing end-to-end backend journey | **1 / 1 passed**, 10.32 seconds |
| Frontend ESLint | Passed |
| Frontend automated tests | **46 / 46 passed**, 9 files |
| Next.js production build | Passed, including recruiter/candidate interview and integration routes |
| Local Ollama interview audit | **12 / 12 task types passed**; recorded durations 185–16,770 ms |
| Local SMTP → Mailpit | Passed; exact fictional audit body verified in Mailpit |
| Google callback registration | Exact URI observed and save confirmed in Console |
| Google testing audience | Connecting account saved and visible as one test user |
| Live Google consent, token refresh and event/Meet journey | **Not yet verified**; user consent required |
| Full manual desktop/tablet/mobile interaction journey | **Not claimed**; responsive implementation and rendering tests are present |

An initial new integration test failed on the overlap bug and passed after the UTC fix. One existing invitation test exceeded its default five-second timeout during the first broader run; the complete final suite passed using a 30-second database-test timeout. Results are not presented as if the earlier failures never occurred.

The new integration workflow uses one company, two recruiters, two vacancies, two candidates and an outside recruiter. It checks idempotency, simultaneous scheduling conflicts, company/candidate boundaries, private notes, evidence coverage, frozen weights, candidate AI separation, state replay/expiry/browser binding, encryption context, attachment-only messaging, cross-thread reply denial, private attachments, shared-interview/chat separation, provider retry/reschedule/cancellation and branded-email revision lifecycle. Google provider boundaries are mocked in these isolated tests; live Ollama and Mailpit were exercised separately.

Audit artifacts: [Ollama results](interview-ai-live-results.json), [Mailpit results](interview-mail-live-results.json). Repeatable scripts: `scripts/interview-ai-smoke.ts`, `scripts/interview-mail-smoke.ts`.

## Remaining verification and operational limits

1. The user must reconnect with the allowed Google account and complete consent. Then verify writable calendar selection and a recruiter-reviewed real event/Meet lifecycle. No real candidate/interviewer test invitations were sent without approved recipients/schedule.
2. Production external-user access requires Google's applicable publishing/verification and stable HTTPS callback configuration. Testing refresh tokens may be subject to Google's testing lifecycle rules.
3. Polling reconciliation can lag. This report does not claim tested bidirectional schedule editing. Platform candidate responses and external Google RSVPs remain separate; the platform does not impersonate a candidate to write their Google response.
4. A Calendar free/busy check cannot atomically reserve another external event source. Unknown calendars are disclosed and acknowledged; final platform conflicts are rechecked transactionally.
5. SMTP interruption after sending but before recording delivery can leave an uncertain SENDING row; delivery review is required before resending. Full production inbox deliverability is not established by Mailpit.
6. Complete manual responsive/accessibility and live multi-user browser/Socket.IO checks remain appropriate before release. Existing automated Socket.IO privacy tests pass; that is not a claim of a new complete manual browser walkthrough.
7. Production use still needs upload malware scanning/isolation, retention policy and multi-instance queue/socket deployment work described in the existing platform report. Role-specific question banks require ongoing professional review.

Additional guides: [OAuth setup](GOOGLE_OAUTH_CONFIGURATION.md), [AI preparation](AI_INTERVIEW_PREPARATION.md), and frontend `docs/INTERVIEWS_MODULE.md`.
