-- A generated tsvector expression supports indexed title and description search.
CREATE INDEX "Job_search_gin" ON "Job" USING GIN
  (to_tsvector('english', title || ' ' || description));

-- Guard invariants even if a future writer bypasses the HTTP validation layer.
ALTER TABLE "Job" ADD CONSTRAINT "Job_salary_range"
  CHECK ("salaryMin" IS NULL OR "salaryMax" IS NULL OR "salaryMin" <= "salaryMax");
ALTER TABLE "Subscription" ADD CONSTRAINT "Subscription_one_owner"
  CHECK (("userId" IS NOT NULL)::int + ("companyId" IS NOT NULL)::int = 1);
CREATE UNIQUE INDEX "Subscription_active_company" ON "Subscription" ("companyId") WHERE active = true;
CREATE UNIQUE INDEX "Subscription_active_user" ON "Subscription" ("userId") WHERE active = true;
