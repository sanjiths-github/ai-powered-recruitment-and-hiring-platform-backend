ALTER TABLE "Application" ADD COLUMN "professionalSnapshot" JSONB,
ADD COLUMN "relevanceScore" DOUBLE PRECISION, ADD COLUMN "analysis" JSONB,
ADD COLUMN "analysisJobUpdatedAt" TIMESTAMP(3), ADD COLUMN "analysisCalculatedAt" TIMESTAMP(3);
ALTER TABLE "RecruiterNote" ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Interview" ADD COLUMN "round" TEXT NOT NULL DEFAULT 'SCREENING';
CREATE INDEX "Application_createdAt_id_idx" ON "Application"("createdAt", "id");
CREATE INDEX "Application_relevanceScore_id_idx" ON "Application"("relevanceScore", "id");
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
-- Extensions are database-wide while isolated tests use a fresh schema per run.
-- Qualify the operator class using its actual namespace, including existing installs.
DO $$
DECLARE extension_schema text;
BEGIN
  SELECT n.nspname INTO extension_schema FROM pg_extension e
  JOIN pg_namespace n ON n.oid=e.extnamespace WHERE e.extname='pg_trgm';
  EXECUTE format('CREATE INDEX "Application_professional_search_idx" ON "Application" USING GIN (("professionalSnapshot"->>''searchText'') %I.gin_trgm_ops)', extension_schema);
END $$;
