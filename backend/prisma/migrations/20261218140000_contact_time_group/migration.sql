-- Прозвон: region + call-time group per contact (filled on upload, existing
-- rows are backfilled at server start), and several bases may be active at once.
ALTER TABLE "Contact" ADD COLUMN "region" TEXT;
ALTER TABLE "Contact" ADD COLUMN "timeGroup" TEXT;
CREATE INDEX "Contact_branchId_status_timeGroup_idx" ON "Contact"("branchId", "status", "timeGroup");
DROP INDEX IF EXISTS "ContactBatch_branchId_active_key";
