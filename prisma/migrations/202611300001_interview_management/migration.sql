-- AlterTable
ALTER TABLE "Interview" ADD COLUMN     "calendarId" TEXT,
ADD COLUMN     "calendarNotificationStatus" TEXT NOT NULL DEFAULT 'NOT_REQUESTED',
ADD COLUMN     "candidateRespondedAt" TIMESTAMP(3),
ADD COLUMN     "candidateResponse" TEXT NOT NULL DEFAULT 'AWAITING',
ADD COLUMN     "companyId" UUID,
ADD COLUMN     "conferenceRequestId" UUID,
ADD COLUMN     "connectionId" UUID,
ADD COLUMN     "creationKey" UUID,
ADD COLUMN     "description" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "eventEtag" TEXT,
ADD COLUMN     "externalResponse" TEXT NOT NULL DEFAULT 'needsAction',
ADD COLUMN     "googleEventId" TEXT,
ADD COLUMN     "googleEventUrl" TEXT,
ADD COLUMN     "lastSyncedAt" TIMESTAMP(3),
ADD COLUMN     "organizerId" UUID,
ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'OTHER',
ADD COLUMN     "reminderMinutes" INTEGER[] DEFAULT ARRAY[1440, 60, 15]::INTEGER[],
ADD COLUMN     "requiredDocuments" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "scheduledById" UUID,
ADD COLUMN     "sendCalendarInvites" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "syncError" TEXT,
ADD COLUMN     "syncStatus" TEXT NOT NULL DEFAULT 'NOT_CONNECTED',
ADD COLUMN     "updatedAt" TIMESTAMP(3) NOT NULL;

-- CreateTable
CREATE TABLE "GoogleOAuthConnection" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "googleSubject" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "accessTokenEncrypted" TEXT,
    "refreshTokenEncrypted" TEXT,
    "expiresAt" TIMESTAMP(3),
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "calendarId" TEXT NOT NULL DEFAULT 'primary',
    "calendarName" TEXT NOT NULL DEFAULT 'Primary calendar',
    "delegateManagers" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'CONNECTED',
    "lastSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleOAuthConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleOAuthState" (
    "hash" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "browserHash" TEXT NOT NULL,
    "verifierEncrypted" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleOAuthState_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "InterviewParticipant" (
    "interviewId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'INTERVIEWER',
    "status" TEXT NOT NULL DEFAULT 'ASSIGNED',

    CONSTRAINT "InterviewParticipant_pkey" PRIMARY KEY ("interviewId","userId")
);

-- CreateTable
CREATE TABLE "InterviewScheduleRevision" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "actorId" UUID NOT NULL,
    "previousStart" TIMESTAMP(3),
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "duration" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewScheduleRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewHistory" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InterviewHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewNote" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewFeedback" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "ratings" JSONB NOT NULL,
    "observations" TEXT NOT NULL,
    "clarification" TEXT NOT NULL DEFAULT '',
    "nextStep" TEXT NOT NULL DEFAULT 'FURTHER_REVIEW',
    "score" DOUBLE PRECISION,
    "coverage" DOUBLE PRECISION NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewPreparation" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "audience" TEXT NOT NULL DEFAULT 'RECRUITER',
    "kind" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InterviewPreparation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewReminder" (
    "id" UUID NOT NULL,
    "interviewId" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "userId" UUID NOT NULL,
    "minutes" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "InterviewReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CalendarSynchronizationTask" (
    "interviewId" UUID NOT NULL,
    "requestedBy" UUID NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'UPSERT',
    "revision" INTEGER NOT NULL,
    "status" "TaskStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockToken" UUID,
    "lockedUntil" TIMESTAMP(3),
    "error" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarSynchronizationTask_pkey" PRIMARY KEY ("interviewId")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleOAuthConnection_userId_companyId_key" ON "GoogleOAuthConnection"("userId", "companyId");

-- CreateIndex
CREATE INDEX "InterviewParticipant_userId_idx" ON "InterviewParticipant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewScheduleRevision_interviewId_revision_key" ON "InterviewScheduleRevision"("interviewId", "revision");

-- CreateIndex
CREATE INDEX "InterviewHistory_interviewId_createdAt_idx" ON "InterviewHistory"("interviewId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewFeedback_interviewId_authorId_key" ON "InterviewFeedback"("interviewId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewPreparation_interviewId_userId_audience_kind_key" ON "InterviewPreparation"("interviewId", "userId", "audience", "kind");

-- CreateIndex
CREATE INDEX "InterviewReminder_status_dueAt_idx" ON "InterviewReminder"("status", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewReminder_interviewId_revision_userId_minutes_key" ON "InterviewReminder"("interviewId", "revision", "userId", "minutes");

-- CreateIndex
CREATE INDEX "CalendarSynchronizationTask_status_availableAt_idx" ON "CalendarSynchronizationTask"("status", "availableAt");

-- CreateIndex
CREATE UNIQUE INDEX "Interview_creationKey_key" ON "Interview"("creationKey");

-- CreateIndex
CREATE UNIQUE INDEX "Interview_googleEventId_key" ON "Interview"("googleEventId");

-- CreateIndex
CREATE UNIQUE INDEX "Interview_conferenceRequestId_key" ON "Interview"("conferenceRequestId");

-- CreateIndex
CREATE INDEX "Interview_companyId_scheduledAt_status_idx" ON "Interview"("companyId", "scheduledAt", "status");

-- CreateIndex
CREATE INDEX "Interview_organizerId_scheduledAt_idx" ON "Interview"("organizerId", "scheduledAt");

-- AddForeignKey
ALTER TABLE "Interview" ADD CONSTRAINT "Interview_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "GoogleOAuthConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewParticipant" ADD CONSTRAINT "InterviewParticipant_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewScheduleRevision" ADD CONSTRAINT "InterviewScheduleRevision_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewHistory" ADD CONSTRAINT "InterviewHistory_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewNote" ADD CONSTRAINT "InterviewNote_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewFeedback" ADD CONSTRAINT "InterviewFeedback_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewPreparation" ADD CONSTRAINT "InterviewPreparation_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewReminder" ADD CONSTRAINT "InterviewReminder_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CalendarSynchronizationTask" ADD CONSTRAINT "CalendarSynchronizationTask_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Legacy interviews retain their recorded application and scheduling information.
