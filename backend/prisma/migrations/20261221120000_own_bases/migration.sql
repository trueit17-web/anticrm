ALTER TABLE "ContactBatch" ADD COLUMN "ownerId" INTEGER;
CREATE INDEX "ContactBatch_ownerId_idx" ON "ContactBatch"("ownerId");
ALTER TABLE "User" ADD COLUMN "sharedMix" INTEGER NOT NULL DEFAULT 100;
