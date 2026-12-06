# Recruiter identity, responsibility and private communication

Implemented locally on 28 November 2026. This report describes the implemented behavior and actual verification, rather than a proposed architecture.

## Features and pages

| Area                             | Location                                               | Implemented behavior                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Individual professional identity | `/recruiter/profile`, sidebar My Profile, account menu | Full name, headline, company-specific designation, professional and recruitment experience, biography, expertise, location, optional HTTPS LinkedIn URL, avatar and background uploads. Company role and actual membership joining date are read-only.                                                       |
| Public visibility                | My Profile → Public profile visibility                 | Explicit field opt-in. Name must be enabled to publish a profile. Email, phone, approval status, company permissions, private storage keys and account credentials are never in public projections. Existing profiles start unpublished.                                                                     |
| Public recruiter identity        | `/recruiters/{userId}?companyId={companyId}`           | Whitelisted professional information and authorized images for an active membership at a verified company. Suspended, removed or deactivated identities are unavailable publicly.                                                                                                                            |
| Recruiter responsibility         | Jobs table, job details → Recruiter responsibility     | Responsible recruiter's avatar/initials, name and company designation; original creator and first recorded publisher remain separate from the current assigned recruiter.                                                                                                                                    |
| Ownership filters                | Jobs → Recruiter responsibility                        | All company jobs, posted by me, assigned to me, and posted by other team members. Unpublished jobs without a publisher use the recorded creator for the posted-by filter.                                                                                                                                    |
| Assignment management            | Job details → Recruiter responsibility                 | Owners/managers choose an eligible active company recruiter, enter a reason and reassign. Original creation and publication records remain intact. Ordinary recruiters cannot edit or transition another recruiter's job.                                                                                    |
| Candidate job discovery          | `/jobs` and `/jobs/{jobId}`                            | Public vacancies, Meet Your Recruiter, public profile link and Message Recruiter. Candidates can select/upload their resume, provide a cover letter, answer screening questions and explicitly submit an application. Messaging starts only after application submission.                                    |
| Private recruiter inbox          | `/recruiter/messages`                                  | Authorized application conversations, per-conversation unread counts, company labels, paged conversations, earlier-message recovery, private files, read receipts, typing and conversation-specific presence.                                                                                                |
| Private candidate inbox          | `/job-seeker/messages`                                 | Separate conversation for every application, even when several applications concern the same company. Job and application links open the corresponding authorized thread directly.                                                                                                                           |
| Personalized recruitment         | Recruiter dashboard                                    | Non-administrators see assigned recruitment statistics, applicants, interviews, activity and matches. Owners/managers retain labelled company statistics. Personal created/assigned-job and applicant counts appear separately. Message snippets always require private participation, including for owners. |
| Explicit history transfer        | Job details → Authorized conversation history handover | Separate confirmation dialog, administrator authorization, mandatory reason, durable handover record and candidate notification. Assignment alone does not expose prior history.                                                                                                                             |

The existing company workspace selector, authentication, invitation acceptance, membership suspension/removal and global recruiter account remain in use. Invited members can open My Profile after signing in. Personal edits do not change membership permissions or create another recruiter profile. Designation is company-specific; the person's general professional biography and experience belong to their existing individual profile.

## Ownership and reassignment rules

`Job.recruiterId` is the existing responsible-recruiter relationship and now explicitly means the current assignee. New jobs additionally record `createdById`, `publishedById` and `lastUpdatedById`. The first recorded publication actor is preserved on later publication/resume. An unknown historical publisher stays unknown. Human administrative pauses record their actor; automated expiry uses a null last-updated actor rather than inventing a person.

Reassignment runs in the existing serializable transaction helper. It validates the administrator and destination membership, records a `JobAssignment`, changes the job assignee, updates application assignments and rotates each affected conversation's message epoch. All former recruiter participants are revoked; the replacement participant starts at the new epoch. Candidates retain access to their own history. Candidates and the replacement recruiter receive durable notifications. Existing scheduled interviews follow the application's current job responsibility.

The original recruiter cannot recover access with an old bearer token, Socket.IO connection, attachment URL, AI task ID or message cursor. Reassigning back to an earlier recruiter also starts a new history boundary. Authorized history transfer resets only the current participant's readable boundary and records the administrator, reason and candidate notice. A company manager's operational oversight does not itself grant message content access.

## Backend API changes

All paths below use `/api/v1`; the generated complete inventory contains 160 operations at `docs/api-endpoints.md`, `docs/openapi.json` and runtime `/docs`.

| Method     | Path                                               | Authorization / purpose                                                                                                                                    |
| ---------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET        | `/recruiters/me/profile?companyId=…`               | Active member's own identity and read-only membership information.                                                                                         |
| PATCH      | `/recruiters/me/profile`                           | Strict professional-field schema; rejects submitted company roles/permissions.                                                                             |
| GET / POST | `/recruiters/me/avatar`                            | Existing own-avatar service reused.                                                                                                                        |
| GET / POST | `/recruiters/me/cover`                             | Own background image, using existing branding storage/signature validation.                                                                                |
| GET        | `/recruiters/{id}/avatar?companyId=…`              | Authenticated company-peer avatar; no public grant implied.                                                                                                |
| GET        | `/public/recruiters/{id}?companyId=…`              | Explicit public-field projection, active membership required.                                                                                              |
| GET        | `/public/recruiters/{id}/image/{kind}?companyId=…` | Avatar/cover only when that individual field is opted in.                                                                                                  |
| GET        | `/recruiters/jobs/{id}/assignment`                 | Administrator-only eligible assignees, assignment history and conversation metadata; no messages.                                                          |
| POST       | `/recruiters/jobs/{id}/assignment`                 | `{recruiterId, reason}`; active company recruiter required.                                                                                                |
| POST       | `/recruiters/conversations/{id}/handover`          | `{reason, confirmHistoryTransfer:true}`; explicit administrator history transfer.                                                                          |
| POST       | `/conversations/{id}/attachments`                  | Authorized participant uploads PNG/JPEG/PDF, up to 5 MB.                                                                                                   |
| GET        | `/message-attachments/{id}`                        | Live participant, membership and readable-history checks before downloading.                                                                               |
| DELETE     | `/message-attachments/{id}`                        | Uploader-only removal of an unsent upload; sent history cannot be removed through this action.                                                             |
| GET        | `/conversations`                                   | Existing endpoint now participant-scoped. Supports existing page/limit plus authorized `conversationId` / `applicationId` filters for direct thread links. |
| GET / POST | `/conversations/{id}/messages`                     | Existing history and send APIs now enforce participants, epochs and attachment ownership.                                                                  |
| POST       | `/conversations/messages/{id}/read`                | Existing receipt endpoint now also enforces the readable message boundary.                                                                                 |
| GET        | `/recruiters/jobs?ownership=…`                     | Adds responsibility filters to the existing company-scoped management query.                                                                               |
| POST / GET | `/ai/tasks`, `/ai/tasks/{id}`                      | Existing queue and task retrieval now support private conversation and activity tasks with repeated authorization checks.                                  |

The existing recruiter dashboard and global search queries were changed so private conversation snippets and search entries are never inherited from company-wide application permissions.

## PostgreSQL and migration safety

Applied non-destructive migrations:

- `202611280001_recruiter_identity_privacy`
- `202611280002_recruiter_privacy_indexes`

Schema changes:

- `CompanyMembership.professional` JSON stores company-specific professional designation without touching the membership role or original joining timestamp.
- `Job.createdById`, `publishedById`, `lastUpdatedById`; existing responsible `recruiterId` and timestamps remain authoritative.
- `Application.assignedRecruiterId` records the current recruiter responsibility.
- `Conversation.companyId`, `jobId`, `candidateId`, `assignedRecruiterId`, `epoch` explicitly identify the recruitment relationship and history boundary.
- `ConversationParticipant` records the user, starting readable epoch and revocation timestamp, with one row per user/conversation.
- `Message.epoch` and `MessageAttachment.epoch` enforce the same visibility boundary for text and files.
- `JobAssignment`, `ConversationHandover`, `MessageAttachment` persist assignment audits, authorized transfers and private file ownership.
- Indexes cover recruiter workload, private participant queries, epoch-bound message reads and assignment/handover history.

The existing `RecruiterProfile` and `User` are reused. Additional personal fields, public visibility and image references use the existing profile details JSON. Existing `AiTask` input/output JSON, notifications, event outbox, audit log and file storage are reused. No duplicate account, profile, conversation system, external AI service or PostgreSQL reset was introduced.

Before this change, the job creation service stored the creator in the otherwise immutable `recruiterId`. That known identity supplies legacy `createdById`. Known publication actors come from recorded PUBLISHED status history only. Conversation associations come from their existing application and job foreign-key relationships. Only the recorded responsible recruiter is backfilled as a recruiter participant; unrelated company owners/managers receive no private grant. Suspended recorded assignees remain blocked by live membership checks and can regain their recorded assignment on reactivation. Removed memberships are not re-granted. Missing historical facts are not substituted with a company owner.

## Privacy controls

1. REST conversation lists and individual history reads require explicit current participation. Membership is checked against PostgreSQL on each recruiter access.
2. Company administrators retain operational statistics and assignment/handover tools, but cannot inspect another recruiter's messages by virtue of being an administrator.
3. Message history, cursor validation, receipts and attachments all enforce the participant's readable epoch. A replacement recruiter sees new messages while prior messages/files remain unavailable until an explicit handover.
4. Sender identity comes from authentication. Attachments must be the sender's pending uploads in that exact conversation and epoch; another person's file ID cannot be attached.
5. Uploads use bounded memory, signature/MIME checks, random private storage names and authenticated download endpoints. Files have no public storage URLs. Public profile images have a separate visibility-checked projection.
6. Socket joins, sends, typing, presence and read events reuse backend access checks. Durable delivery resolves current recipients and rechecks outbound authorization, including queued messages created before reassignment or suspension. Company-wide socket rooms are not used for private content delivery.
7. Unread counts and dashboard previews exclude inaccessible historical epochs. Global recruiter search uses private conversation participation rather than broad application oversight.
8. Private AI tasks check authorization during enqueue, worker execution, completion and subsequent task retrieval. Changing assignment/history boundaries invalidates access to old conversation AI output.
9. TanStack Query keys scope private resources by account and conversation/company. Existing session/workspace revocation handling clears private caches. New assignment/handover events refresh inboxes and appropriate candidate job information.

## AI integrations

| Task                                       | UI / purpose                              | Source and safeguards                                                                                                                                                                                                                                            |
| ------------------------------------------ | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RECRUITER_ACTIVITY_SUMMARY`               | Dashboard → My recruitment activity       | Server-calculated personal created/assigned jobs, application statuses and upcoming interview counts. The model selects recruitment activities; displayed statistics come directly from recorded counts. No private message retrieval or performance prediction. |
| `CONVERSATION_SUMMARY`                     | Private inbox → Summarize                 | Model selects IDs from up to 20 authorized messages; the backend returns their actual text as an extractive recap. Invented message IDs are rejected.                                                                                                            |
| `CONVERSATION_REPLY`                       | Private inbox → Suggest reply             | Authorized visible discussion only. Result is a reviewable draft and cannot send itself.                                                                                                                                                                         |
| `MESSAGE_REWRITE`                          | Private inbox → Rewrite draft             | Authorized conversation plus the recruiter's editable draft. Numeric claims are validated against source.                                                                                                                                                        |
| `CONVERSATION_FOLLOW_UP`                   | Private inbox → Follow-up                 | Authorized conversation, without automatic scheduling, offers or hiring decisions.                                                                                                                                                                               |
| Existing application interview preparation | Assigned applicant detail → AI assistance | Existing professional/resume/job evidence and application authorization remain in use. Conversation history is not silently added to interview evidence.                                                                                                         |

All five new tasks use the existing local Ollama integration and centralized task-family routing. The installed `llama3.2:3b` is used: it is already available locally, supports the project's structured-generation workflow and fits the development machine's resource constraints. Conversation/activity summaries use the analysis family; communication drafts use drafting. Other installed models can be configured through the existing `OLLAMA_TASK_MODELS` setting. No uninstalled model is claimed to have been benchmarked.

The existing queue, bounded context/output budgets, timeout/retry handling, usage accounting and user/company/source/policy-scoped cache are retained. Sources are bounded to 20 visible messages with limited text per message. Caches include conversation epoch and readable-history boundary; they are never shared between recruiters. Prompt/cache policy is versioned `recruitment-v3-private`.

## Actual testing results

| Check                                    | Observed result                                                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend unit tests                       | 18 passed, including unsupported activity suppression and rejection of invented conversation evidence.                                                                                                                         |
| Backend integration suite                | 70 passed across 9 files using isolated PostgreSQL test schemas and all 14 migrations. Command: `npm run test:integration -- --hookTimeout=30000`.                                                                             |
| Expanded recruiter privacy workflow      | Passed. Two individual recruiters, one company, two separately owned jobs, two candidate accounts and three applications; real HTTP, PostgreSQL and authenticated Socket.IO. Repeated after direct-thread filtering was added. |
| Existing recruitment end-to-end workflow | 1 passed; onboarding, applications, durable messaging and interview functionality remain covered.                                                                                                                              |
| Frontend component/contract tests        | 43 passed across 8 files, including 4 new identity/private-inbox/ownership tests.                                                                                                                                              |
| Production builds                        | Backend TypeScript build and Next.js production build passed.                                                                                                                                                                  |
| Lint                                     | Frontend and backend passed without warnings in the verified runs.                                                                                                                                                             |
| API documentation                        | Regenerated for 160 operations.                                                                                                                                                                                                |
| Responsive browser fixture               | Actual My Profile component and production CSS rendered in headless Chrome at 320, 768 and 1440 CSS pixels. Observed document widths: 305, 768 and 1440; no horizontal overflow. The mobile screenshot was visually inspected. |
| Local service readiness                  | API `/health/ready` and Next.js `/jobs` returned HTTP 200 after restoring development services.                                                                                                                                |

The expanded workflow verifies both recruiters can edit their own profile; permission injection is rejected; private/public background images respect individual visibility; candidates see the correct published recruiter; ordinary recruiters cannot reassign jobs; an owner cannot read another recruiter's private conversation; private PDFs cannot be downloaded by nonparticipants; unread counts are personal; unauthorized Socket.IO joins and outbound private delivery are rejected; typing is conversation-specific; new AI tasks complete through the queue; old AI output and queued socket payloads become inaccessible after reassignment; old messages/files remain hidden from the replacement recruiter; explicit handover restores intended history with candidate notification; and suspended/removed memberships are blocked while the candidate retains their own conversation access.

One early regression run caught an authentication middleware mounted too broadly; it was scoped to conversation/file paths. The expanded image test also caught cover uploads being stored under the avatar key; this was corrected to use the requested image kind. The final targeted workflow and full regression suite passed after these fixes. The existing large discovery setup exceeded its original 10-second fixture hook during a run; the isolated test runner now forwards Vitest flags and verification uses a 30-second hook budget. No business authorization was relaxed to make tests pass.

### Actual local Ollama run

`npx tsx scripts/private-recruitment-ai-smoke.ts` executed each new task individually against the locally running service with fictional professional discussion. It does not create applications, reserve credits or modify business records. Complete inputs/output context, model metadata and timing evidence are in `docs/private-recruitment-ai-results.json`.

| Task                      | Result | Wall time |
| ------------------------- | ------ | --------- |
| Conversation summary      | Passed | 9.611 s   |
| Reply suggestion          | Passed | 1.121 s   |
| Follow-up suggestion      | Passed | 1.112 s   |
| Message rewriting         | Passed | 1.378 s   |
| Personal activity summary | Passed | 0.352 s   |

The first call included approximately 8.338 seconds of model loading. These fixture timings are observations, not production latency guarantees. Earlier platform-wide AI review evidence remains separately documented in `AI_RECRUITMENT_REVIEW.md`; it is not represented as a newly repeated 22-task live benchmark.

## Limits and next steps

- Public profiles require deliberate opt-in. Existing recruiters must save visibility preferences before candidates see their professional identity; private account fields are not published as a shortcut.
- Conversation summaries are extractive and bounded to the latest 20 visible messages. They are an aid to reading, not an exhaustive semantic account of long discussions. Older messages remain available through authorized history pagination.
- Generated replies and rewrites still require factual review. Source boundaries and numeric checks cannot prove all generated prose correct. Nothing sends, grades candidates, hires or rejects automatically.
- Profile images and message attachments use local private file storage. Signature/MIME/size checks are implemented; antivirus scanning, production object-storage encryption and lifecycle cleanup of abandoned uploads remain deployment work.
- The functional recruitment workflow was tested through real HTTP, PostgreSQL and Socket.IO. Frontend rendering and a browser layout fixture were checked separately. Native Windows Computer Use was unavailable, so a complete interactive browser walkthrough of every new form/dialog was not performed or claimed.
- Historical messages and original responsibility are preserved; information a person had already read or downloaded before revocation cannot be retroactively withdrawn from their device.

For normal local use: sign in as a recruiter, open **My Profile**, complete professional details and choose public visibility; use **Jobs** to review responsibility; owners/managers can reassign from job details; recruiters and candidates open their respective **Private Messages** inboxes. Review the separate handover confirmation only when recruitment continuity requires earlier private history.
