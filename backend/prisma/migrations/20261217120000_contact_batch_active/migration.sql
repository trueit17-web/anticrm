-- Прозвон: only one batch per branch is "active" and feeds the call queue.
ALTER TABLE "ContactBatch" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT false;

-- Keep current behaviour after the upgrade: the newest batch of each branch
-- stays in work, older ones wait until an admin activates them.
UPDATE "ContactBatch" SET "isActive" = true
WHERE "id" IN (SELECT DISTINCT ON ("branchId") "id" FROM "ContactBatch" ORDER BY "branchId", "createdAt" DESC, "id" DESC);

-- At most one active batch per branch.
CREATE UNIQUE INDEX "ContactBatch_branchId_active_key" ON "ContactBatch"("branchId") WHERE "isActive";
