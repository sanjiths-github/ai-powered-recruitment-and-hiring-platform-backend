-- Preserve actual legacy relationships without inventing unrecorded organizers.
UPDATE "Interview" i SET "companyId"=j."companyId" FROM "Application" a JOIN "Job" j ON a."jobId"=j.id WHERE i."applicationId"=a.id AND i."companyId" IS NULL;
UPDATE "Interview" SET provider=CASE WHEN type='PHONE' THEN 'PHONE' WHEN type='IN_PERSON' THEN 'IN_PERSON' ELSE 'OTHER' END WHERE "scheduledById" IS NULL;
UPDATE "Interview" SET "candidateResponse"=CASE WHEN status='CONFIRMED' THEN 'ACCEPTED' WHEN status='RESCHEDULE_REQUESTED' THEN 'RESCHEDULE_REQUESTED' ELSE "candidateResponse" END WHERE "scheduledById" IS NULL;
ALTER TABLE "Interview" ADD COLUMN scorecard JSONB NOT NULL DEFAULT '{"technical":30,"problemSolving":25,"experience":20,"communication":10,"practical":15}';
ALTER TABLE "GoogleOAuthConnection" ADD COLUMN "shareAvailability" BOOLEAN NOT NULL DEFAULT false;
