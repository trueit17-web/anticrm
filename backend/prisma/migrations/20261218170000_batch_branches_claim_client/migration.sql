-- Прозвон: bases shared between branches, per-browser claims.
ALTER TABLE "ContactBatch" ADD COLUMN "branchIds" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
UPDATE "ContactBatch" SET "branchIds" = ARRAY["branchId"];
ALTER TABLE "Contact" ADD COLUMN "claimedClient" TEXT;
