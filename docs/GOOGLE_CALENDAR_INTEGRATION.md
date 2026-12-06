# Calendar and interview backend

## Architecture and security

`modules/integrations/google` owns per-user/per-company OAuth connections, AES-256-GCM encryption with recruiter/company authenticated context, PKCE, a ten-minute single-use state bound to an active platform session and HttpOnly browser cookie, calendar selection and free/busy probing. Tokens are never returned by status APIs. Refresh tokens are preserved when a same-account token response omits them; account changes reset calendar selection/delegation. Revoked authorization produces a reconnect requirement. Current membership is rechecked before provider use.

Calendar mutation requires the organizer, or an owner/hiring manager explicitly delegated by that connection's owner. Company membership alone does not authorize using another recruiter's credentials. Sharing busy ranges is separately opt-in. No unrelated calendar titles/descriptions are returned by availability endpoints. When excluding an existing interview, the probe uses the event's original calendar and requests only minimal event time fields.

## Database and workers

Three additive migrations extend Interview and add GoogleOAuthConnection, GoogleOAuthState, InterviewParticipant, InterviewScheduleRevision, InterviewHistory, InterviewNote, InterviewFeedback, InterviewPreparation, InterviewReminder and CalendarSynchronizationTask. Message gains an optional reply reference. Existing company IDs/provider values are backfilled from known relationships; missing historical organizers are not guessed. Existing PostgreSQL business data is not reset.

Scheduling uses an application-scoped idempotency UUID. Global candidate/panel overlap checks and insertion run in a serializable transaction with serialization retries. UTC timestamp comparisons are explicit, avoiding the PostgreSQL session timezone conversion bug found by the new workflow test. Rescheduling requires the current revision and records history. Cancelling never rejects an application.

The independent calendar worker leases durable tasks, uses stable event IDs and conference request IDs, and fences completion against the current revision/lease. Provider retries GET the stable event before writing, preventing a harmless retry from reissuing invitations. Reschedules PATCH the same event with an ETag guard. Meet conference creation is asynchronous; only Google's returned video URL is stored. Cancellations preserve platform history and delete the provider event. Sync failures remain visible and retryable.

Periodic reconciliation runs every ten minutes; it reads attendee RSVP independently from platform responses and does not overwrite a newer explicit platform response. Externally cancelled events cancel local pending reminders. External schedule edits are not silently adopted as approved platform reschedules: organizers should review and reschedule through the platform. There is no public push webhook requirement for this local polling implementation.

`sendUpdates=all` is recorded as a provider invitation request, not proof of delivery. Optional branded email uses the existing configured mail transport. SMTP acceptance, failure and pending/sending status are separate from Calendar status. Reschedule/cancellation emails preserve the initial branded-email opt-in. Failed attempts can be explicitly retried. A crash after SMTP acceptance but before persistence leaves an uncertain SENDING attempt requiring delivery review; automatic retries would risk duplicate emails.

Revision-bound in-app reminders support 24 hours, one hour and fifteen minutes. Stale revisions and cancelled schedules cannot produce new reminders. Recruiter membership is rechecked before reminder delivery.

## APIs

All paths use `/api/v1`; see generated `openapi.json`, `openapi.yaml` and `/docs`.

- `GET /integrations/google/status`, `/connect`, `/calendars` with `companyId`.
- `GET /integrations/google/callback` public, state/cookie validated.
- `PATCH /integrations/google/calendar`, `POST /disconnect`, `POST /availability`.
- `GET /recruiters/interviews`, `/calendar`, `/context`; `POST /recruiters/interviews`.
- `GET /recruiters/interviews/:id`; POST `reschedule`, `cancel`, `start`, `complete`, `no-show`, `sync`, `retry-email`.
- `PATCH /recruiters/interviews/:id/panel`; `PUT /:id/scorecard` before first feedback.
- `GET /:id/history`, `/notes`, `/feedback`; POST own notes/feedback; DELETE own note.
- `POST /recruiters/interviews/availability`; authorized candidate and active company panel only.
- `GET /candidates/interviews`, `/:id`, `/:id/resume`, `/:id/calendar.ics`; POST `accept`, `decline`, `request-reschedule`.
- Both audiences have own `GET/POST/PATCH /.../interviews/:id/preparation`; POST queues the existing AI worker.

Company interview visibility never grants private conversation access. Detail DTOs include a conversation ID only after the existing conversation policy succeeds. Candidate DTOs exclude internal feedback, score weights, notes and recruiter AI preparation. VIEWER memberships remain read-only, with interview visibility restricted to assigned panel participation.

## Operational limits

Calendar races outside the platform cannot be atomically prevented by Google's free/busy API. Unconnected/unshared calendars are explicitly UNKNOWN and require scheduler acknowledgment. Periodic reconciliation can lag. Platform responses and Google RSVP remain separately visible; a candidate's platform response is not written into their Google account. Multi-instance deployment requires shared dispatch/Socket.IO infrastructure already identified by the existing platform report.

References: [Calendar event insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert), [FreeBusy](https://developers.google.com/workspace/calendar/api/v3/reference/freebusy/query).
