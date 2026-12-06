# Database model

The local `remote_saas` PostgreSQL database contains **39 Prisma models**, plus Prisma's migration history table. Five additive migrations establish the schema, indexes, salary/subscription constraints, team preferences/reports, shared usage counters and recruiter/matching foreign keys. No existing database was reset or deleted.

SQL table names match the PascalCase Prisma model names. UUIDs identify business entities. Join tables use compound primary keys. Times are stored as UTC instants; interview display timezones are separate strings. Flexible professional histories and immutable submission documents use bounded JSON rather than duplicating whole entity trees across multiple tables.

| Models                                                             | Purpose and relationships                                                                                                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User, Session, ConsumedRefreshToken, AccountToken                  | Normalized unique email, password hash and account role; many sessions; consumed refresh hashes belong to a session; expiring verification/reset hashes belong to a user |
| CandidateProfile, RecruiterProfile                                 | Optional one-to-one role profiles keyed by User ID; private candidate defaults; separate human recruiter approval                                                        |
| Company, CompanyMembership, CompanyVerification, CompanyInvitation | Company domain/slug uniqueness; explicit active user/company membership; review history; hashed email-bound team invitations                                             |
| Category                                                           | Unique category slug with optional parent relationship                                                                                                                   |
| Skill, SkillAlias, CandidateSkill, JobSkill                        | Shared normalized taxonomy; unique alias mapping; compound candidate/skill and job/skill relationships; required/preferred designation                                   |
| Job                                                                | Company, posting recruiter and category foreign keys; lifecycle, geography, salary, deadline and screening definitions                                                   |
| Resume                                                             | Owner, randomized private key, integrity hash, extracted text and immutable file version                                                                                 |
| Application, ApplicationHistory, RecruiterNote                     | Unique candidate/job submission; selected resume FK; exact JSON job and screening snapshot; finalized cover letter; status history; separately queried private notes     |
| SavedJob, SavedSearch, CompanyFollower                             | Candidate/job bookmark uniqueness; validated saved filter JSON with alert cursor; candidate/company follow uniqueness                                                    |
| Match                                                              | Unique candidate/job relevance record with calculation version, explanation and update timestamp                                                                         |
| Invitation                                                         | Unique candidate/job invitation; candidate, posting recruiter and job references; no automatic application or chat                                                       |
| CoverLetter                                                        | Owner and editable draft text; logical job identifier; finalized application text is a separate immutable snapshot                                                       |
| Conversation, Message, MessageReceipt                              | One conversation per application; sender/client UUID uniqueness; indexed conversation/time/id history; explicit per-recipient delivery/read timestamps                   |
| Interview                                                          | Application FK; UTC scheduled time, IANA timezone, type, duration and candidate response                                                                                 |
| Notification, OutboxEvent                                          | Persistent user inbox; transactional event dispatch records. Outbox `deliveredAt` means dispatched, not client-confirmed message delivery                                |
| AiTask                                                             | Owner, kind, private source snapshot, validated result, attempt count, scheduling time, lease and fencing token                                                          |
| AuditLog, Report                                                   | Administrative actions and resource identifiers; unique reporter/target/type abuse reports, resolution and reviewer metadata                                             |
| Plan, Subscription                                                 | Database-defined allowances; exactly one user or company owner; partial indexes permit only one active subscription per owner                                            |
| UsageCounter, CompanyUsageCounter                                  | Compound user or company, feature metric and UTC calendar month counters; reserved in serializable transactions                                                          |

Some immutable historical actor IDs, outbox recipient IDs and polymorphic report target IDs are scalar references rather than Prisma relations. Report targets are checked in the service layer before creation. These are explicit consolidation choices, not permission grants. Administrators cannot use arbitrary report target UUIDs to read unreported private messages.

## Entity relationships

Solid relationships below correspond to declared Prisma relations; dotted relationships describe logical historical identifiers. The source schema is authoritative for optionality and indexes.

```mermaid
erDiagram
  User ||--o{ Session : has
  Session ||--o{ ConsumedRefreshToken : consumes
  User ||--o{ AccountToken : receives
  User ||--o| CandidateProfile : owns
  User ||--o| RecruiterProfile : owns
  User ||--o{ CompanyMembership : joins
  Company ||--o{ CompanyMembership : grants
  Company ||--o{ CompanyVerification : reviews
  Company ||--o{ CompanyInvitation : invites
  Company ||--o{ Job : posts
  User ||--o{ Job : recruits
  Category o|--o{ Category : parents
  Category ||--o{ Job : categorizes
  Skill ||--o{ SkillAlias : normalizes
  Skill ||--o{ CandidateSkill : labels
  CandidateProfile ||--o{ CandidateSkill : confirms
  Skill ||--o{ JobSkill : labels
  Job ||--o{ JobSkill : requires_or_prefers
  User ||--o{ Resume : owns
  User ||--o{ Application : submits
  Job ||--o{ Application : receives
  Resume o|--o{ Application : snapshots_version
  Application ||--o{ ApplicationHistory : changes
  Application ||--o{ RecruiterNote : contains_private_notes
  User ||--o{ SavedJob : saves
  Job ||--o{ SavedJob : bookmarked
  User ||--o{ SavedSearch : saves
  User ||--o{ CompanyFollower : follows
  Company ||--o{ CompanyFollower : followed
  CandidateProfile ||--o{ Match : scores
  Job ||--o{ Match : scores
  Job ||--o{ Invitation : invites_to
  User ||--o{ Invitation : receives_or_sends
  User ||--o{ CoverLetter : drafts
  Job ||..o{ CoverLetter : logical_job_id
  Application ||--o| Conversation : enables
  Conversation ||--o{ Message : stores
  User ||--o{ Message : sends
  Message ||--o{ MessageReceipt : acknowledges
  User ||--o{ MessageReceipt : confirms
  Application ||--o{ Interview : schedules
  User ||--o{ Notification : receives
  User ||..o{ OutboxEvent : recipient_id
  User ||--o{ AiTask : requests
  User ||..o{ AuditLog : actor_id
  User ||--o{ Report : reports
  Plan ||--o{ Subscription : defines
  User o|--o{ Subscription : subscribes
  Company o|--o{ Subscription : subscribes
  User ||--o{ UsageCounter : consumes
  Company ||--o{ CompanyUsageCounter : shares
```

## Transactional guarantees

- Nested registration creates the role-specific profile with the user.
- Company creation creates owner membership and a real free subscription atomically.
- Publication checks current company/recruiter approval, membership, deadline and the shared active-job allowance.
- Concurrent application submissions observe a unique candidate/job constraint and a serializable transaction; history, notifications and conversation commit together.
- A referenced resume cannot be deleted. Job edits cannot rewrite stored application snapshots.
- Message persistence, rate-limit count, idempotency, notifications and outbox records commit together.
- AI admission reserves monthly usage with the queued task; worker completions check their lease fencing token.
- Refresh rotation consumes an old hash and writes its replacement atomically. Replayed consumed hashes revoke their session.

## Operational commands

`db:setup` checks the PostgreSQL control database and creates only a missing explicitly named localhost database. `db:migrate` uses `prisma migrate deploy`; it does not invoke a destructive reset. `demo:seed` uses upserts and preserves existing rows. Inspect changes and create a reviewed new additive migration when extending this model.

Tests use a separate database and fresh schema per invocation. No cleanup command is included because it would be destructive; retained test schemas can be inspected after failures.
