-- Preserve existing ownership, and never infer an unknown publication actor.
ALTER TABLE "CompanyMembership" ADD COLUMN "professional" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "Job" ADD COLUMN "createdById" UUID, ADD COLUMN "publishedById" UUID, ADD COLUMN "lastUpdatedById" UUID;
UPDATE "Job" SET "createdById" = "recruiterId";
UPDATE "Job" j SET "publishedById" = h."actorId" FROM (
 SELECT DISTINCT ON ("jobId") "jobId", "actorId" FROM "JobStatusHistory" WHERE "toStatus"='PUBLISHED' ORDER BY "jobId","createdAt"
) h WHERE h."jobId"=j.id;
ALTER TABLE "Application" ADD COLUMN "assignedRecruiterId" UUID;
UPDATE "Application" a SET "assignedRecruiterId"=j."recruiterId" FROM "Job" j WHERE j.id=a."jobId";
ALTER TABLE "Conversation" ADD COLUMN "companyId" UUID, ADD COLUMN "jobId" UUID, ADD COLUMN "candidateId" UUID, ADD COLUMN "assignedRecruiterId" UUID, ADD COLUMN "epoch" INTEGER NOT NULL DEFAULT 0;
UPDATE "Conversation" c SET "companyId"=j."companyId", "jobId"=j.id, "candidateId"=a."candidateId", "assignedRecruiterId"=j."recruiterId" FROM "Application" a JOIN "Job" j ON j.id=a."jobId" WHERE c."applicationId"=a.id;
ALTER TABLE "Message" ADD COLUMN "epoch" INTEGER NOT NULL DEFAULT 0;
CREATE TABLE "ConversationParticipant" (
 "conversationId" UUID NOT NULL REFERENCES "Conversation"(id), "userId" UUID NOT NULL REFERENCES "User"(id),
 "fromEpoch" INTEGER NOT NULL DEFAULT 0, "revokedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("conversationId","userId")
);
CREATE INDEX "ConversationParticipant_userId_revokedAt_idx" ON "ConversationParticipant"("userId","revokedAt");
INSERT INTO "ConversationParticipant"("conversationId","userId") SELECT id,"candidateId" FROM "Conversation" WHERE "candidateId" IS NOT NULL;
-- Only the recorded responsible recruiter is granted access; company administration grants none.
INSERT INTO "ConversationParticipant"("conversationId","userId") SELECT c.id,c."assignedRecruiterId" FROM "Conversation" c JOIN "CompanyMembership" m ON m."userId"=c."assignedRecruiterId" AND m."companyId"=c."companyId" WHERE m.active AND m."removedAt" IS NULL ON CONFLICT DO NOTHING;
CREATE TABLE "JobAssignment" (
 id UUID PRIMARY KEY, "jobId" UUID NOT NULL REFERENCES "Job"(id), "previousRecruiterId" UUID NOT NULL, "recruiterId" UUID NOT NULL, "actorId" UUID NOT NULL, reason TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "ConversationHandover" (
 id UUID PRIMARY KEY, "conversationId" UUID NOT NULL REFERENCES "Conversation"(id), "actorId" UUID NOT NULL, "recruiterId" UUID NOT NULL, reason TEXT NOT NULL, "candidateNotifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE "MessageAttachment" (
 id UUID PRIMARY KEY, "conversationId" UUID NOT NULL REFERENCES "Conversation"(id), "messageId" UUID REFERENCES "Message"(id), "uploadedBy" UUID NOT NULL, epoch INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, mime TEXT NOT NULL, "storageKey" TEXT NOT NULL UNIQUE, size INTEGER NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
