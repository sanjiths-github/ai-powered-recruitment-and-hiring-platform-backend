-- Index private message boundaries and recruiter-specific workload queries.
CREATE INDEX "Job_companyId_recruiterId_status_idx" ON "Job"("companyId","recruiterId",status);
CREATE INDEX "Application_assignedRecruiterId_status_idx" ON "Application"("assignedRecruiterId",status);
CREATE INDEX "Conversation_assignedRecruiterId_companyId_idx" ON "Conversation"("assignedRecruiterId","companyId");
CREATE INDEX "Message_conversationId_epoch_createdAt_id_idx" ON "Message"("conversationId",epoch,"createdAt",id);
CREATE INDEX "JobAssignment_jobId_createdAt_idx" ON "JobAssignment"("jobId","createdAt");
CREATE INDEX "ConversationHandover_conversationId_createdAt_idx" ON "ConversationHandover"("conversationId","createdAt");
CREATE INDEX "MessageAttachment_conversationId_epoch_idx" ON "MessageAttachment"("conversationId",epoch);
-- A suspended original assignee remains blocked by live membership checks. Restoring that
-- membership may restore its recorded assignment; no unrelated administrator is added.
INSERT INTO "ConversationParticipant"("conversationId","userId","fromEpoch")
 SELECT c.id,c."assignedRecruiterId",c.epoch FROM "Conversation" c
 JOIN "CompanyMembership" m ON m."userId"=c."assignedRecruiterId" AND m."companyId"=c."companyId"
 WHERE m."removedAt" IS NULL AND NOT m.active
 ON CONFLICT DO NOTHING;
