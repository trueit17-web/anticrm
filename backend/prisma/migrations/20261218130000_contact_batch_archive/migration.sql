-- Прозвон: archived bases (deleted with worked contacts) are kept for history.
ALTER TABLE "ContactBatch" ADD COLUMN "archivedAt" TIMESTAMP(3);
