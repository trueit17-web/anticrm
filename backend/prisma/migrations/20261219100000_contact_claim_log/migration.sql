CREATE TABLE "ContactClaim" (
  "id" SERIAL PRIMARY KEY,
  "contactId" INTEGER NOT NULL REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "ContactClaim_contactId_idx" ON "ContactClaim"("contactId");
INSERT INTO "ContactClaim" ("contactId", "userId", "createdAt")
  SELECT "id", "claimedById", COALESCE("claimedAt", "updatedAt") FROM "Contact" WHERE "claimedById" IS NOT NULL;
