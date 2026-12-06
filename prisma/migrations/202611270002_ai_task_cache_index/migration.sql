-- Bound per-user, task-kind cache/history reads without changing existing task records.
CREATE INDEX "AiTask_userId_kind_createdAt_idx" ON "AiTask"("userId", "kind", "createdAt");
