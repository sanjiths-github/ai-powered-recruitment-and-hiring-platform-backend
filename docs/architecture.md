# Architecture and recruitment flows

The application is a modular monolith. PostgreSQL stores authoritative recruitment state, queue leases and durable events. The API and worker are separate processes in the same codebase. No social feed, external job scraping, LinkedIn OAuth, Gmail OAuth or paid AI provider is present.

## Overall architecture

```mermaid
flowchart TD
  Frontend --> Express
  Frontend --> SocketIO
  Express --> Authentication
  SocketIO --> Authentication
  Authentication --> Authorization
  Authorization --> Validation
  Validation --> Services
  Services --> Prisma
  Prisma --> PostgreSQL
  Services --> PrivateStorage
  Services --> MockMailOrSMTP
  PostgreSQL --> TaskWorker
  TaskWorker --> Ollama
  Ollama --> SchemaAndEvidenceValidation
  SchemaAndEvidenceValidation --> PostgreSQL
  PostgreSQL --> OutboxDispatcher
  OutboxDispatcher --> SocketIO
```

## Recruiter onboarding

```mermaid
flowchart TD
  Register --> VerifyEmail
  VerifyEmail --> ConfirmRecruiterProfile
  ConfirmRecruiterProfile --> CreateCompanyOrAcceptTeamInvitation
  CreateCompanyOrAcceptTeamInvitation --> RequestCompanyReview
  RequestCompanyReview --> AdministratorDecision
  AdministratorDecision -->|approved company and recruiter| Completed
  AdministratorDecision -->|rejected| CorrectAndResubmit
  CorrectAndResubmit --> RequestCompanyReview
```

## Job publication

```mermaid
flowchart TD
  HiringRequirements --> ManualDraft
  HiringRequirements --> OptionalQueuedAIDraft
  OptionalQueuedAIDraft --> RecruiterReview
  RecruiterReview --> ManualDraft
  ManualDraft --> RequiredAndPreferredSkillIDs
  RequiredAndPreferredSkillIDs --> PublicationTransaction
  PublicationTransaction --> VerifiedAccountAndCompany
  VerifiedAccountAndCompany --> WritableMembership
  WritableMembership --> ActivePlanAndJobAllowance
  ActivePlanAndJobAllowance --> FutureDeadline
  FutureDeadline --> Published
  Published --> PublicSearch
  Published --> CompanyFollowerNotification
```

## Candidate matching

```mermaid
flowchart TD
  ConfirmedCandidate --> CanonicalSkillIDs
  PublishedJob --> CanonicalSkillIDs
  CanonicalSkillIDs --> BoundDatabasePool
  BoundDatabasePool --> SkillsExperiencePreferencesSalary
  SkillsExperiencePreferencesSalary --> NormalizeAvailableWeights
  NormalizeAvailableWeights --> RelevanceScore
  BoundDatabasePool --> EligibilityCheck
  EligibilityCheck --> EligibleIneligibleOrUnknown
  RelevanceScore --> VersionedMatchRecord
  VersionedMatchRecord --> CandidateRecommendations
  VersionedMatchRecord --> OptedInRecruiterDiscovery
```

## Resume analysis

```mermaid
flowchart TD
  CandidatePDF --> SignatureSizeAndOwnershipChecks
  SignatureSizeAndOwnershipChecks --> PrivateImmutableFile
  PrivateImmutableFile --> ExtractText
  ExtractText -->|no text| OCRRequired
  ExtractText -->|text available| QueuedAnalysis
  QueuedAnalysis --> OllamaStructuredJSON
  OllamaStructuredJSON --> SchemaAndSourceEvidence
  SchemaAndSourceEvidence --> ReviewableDraft
  ReviewableDraft --> CandidateCorrectionsAndConfirmation
  CandidateCorrectionsAndConfirmation --> ConfirmedProfileWrite
```

## Application submission

```mermaid
flowchart TD
  CandidateReview --> ExplicitConsent
  ExplicitConsent --> SerializableTransaction
  SerializableTransaction --> CheckOpenJob
  CheckOpenJob --> ValidateOwnedResumeAndAnswers
  ValidateOwnedResumeAndAnswers --> UniqueCandidateJobConstraint
  UniqueCandidateJobConstraint --> ImmutableApplicationSnapshot
  ImmutableApplicationSnapshot --> StatusHistory
  ImmutableApplicationSnapshot --> ApplicationConversation
  ImmutableApplicationSnapshot --> NotificationAndOutbox
  NotificationAndOutbox --> Commit
```

## Real-time messaging

```mermaid
sequenceDiagram
  participant Client
  participant API
  participant DB as PostgreSQL
  participant Dispatcher
  participant Recipient
  Client->>API: Authenticated message and clientId
  API->>DB: Check session and application membership
  API->>DB: Persist message and outbox atomically
  DB-->>API: Commit
  API-->>Client: Persisted message acknowledgement
  Dispatcher->>DB: Read pending outbox
  Dispatcher->>DB: Recheck current recipient authorization
  Dispatcher->>Recipient: message:new with eventId
  Recipient->>API: Explicit delivery or read acknowledgement
  API->>DB: Persist recipient receipt
```

## AI task processing

```mermaid
flowchart TD
  BoundedTaskRequest --> AuthorizationAndSourceSnapshot
  AuthorizationAndSourceSnapshot --> AtomicUsageReservation
  AtomicUsageReservation --> PendingTask
  PendingTask --> PostgreSQLAdvisoryClaim
  PostgreSQLAdvisoryClaim --> LeaseAndFencingToken
  LeaseAndFencingToken --> LocalOllama
  LocalOllama --> ZodAndSourceValidation
  ZodAndSourceValidation -->|valid| CompletedDraft
  ZodAndSourceValidation -->|invalid| FailedTask
  LocalOllama -->|timeout or unavailable| BoundedRetry
  BoundedRetry --> PendingTask
  CompletedDraft --> OwnerNotification
  CrashedWorker --> ExpiredLeaseRecovery
  ExpiredLeaseRecovery --> PostgreSQLAdvisoryClaim
```

The [entity relationship diagram](database.md) completes the database view. The implementation status records bounded-pool, scheduling, privacy-retention and multi-instance limitations.
