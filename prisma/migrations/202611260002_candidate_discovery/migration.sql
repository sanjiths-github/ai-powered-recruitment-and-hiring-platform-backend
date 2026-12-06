ALTER TABLE "CandidateProfile" ADD COLUMN "availability" TEXT NOT NULL DEFAULT 'NOT_SPECIFIED',
ADD COLUMN "invitationsEnabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "invitationEmailEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "salaryVisible" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Match" ALTER COLUMN "score" DROP NOT NULL;
ALTER TABLE "Match" ADD COLUMN "candidateRevision" TIMESTAMP(3), ADD COLUMN "jobRevision" TIMESTAMP(3), ADD COLUMN "history" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Invitation" ADD COLUMN "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "sentCount" INTEGER NOT NULL DEFAULT 1, ADD COLUMN "emailStatus" TEXT NOT NULL DEFAULT 'NOT_REQUESTED';
ALTER TABLE "Application" ADD COLUMN "invitationId" UUID;
CREATE UNIQUE INDEX "Application_invitationId_key" ON "Application"("invitationId");
ALTER TABLE "Application" ADD CONSTRAINT "Application_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "Invitation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE TABLE "CandidateCompanyBlock" ("candidateId" UUID NOT NULL,"companyId" UUID NOT NULL,"createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY ("candidateId","companyId"));
ALTER TABLE "CandidateCompanyBlock" ADD CONSTRAINT "CandidateCompanyBlock_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "CandidateProfile"("userId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CandidateCompanyBlock" ADD CONSTRAINT "CandidateCompanyBlock_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Match_jobId_score_id_idx" ON "Match"("jobId","score","id");
CREATE INDEX "Invitation_jobId_status_createdAt_idx" ON "Invitation"("jobId","status","createdAt");
