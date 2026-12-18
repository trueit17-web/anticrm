-- Прозвон: DaData address standardization.
ALTER TABLE "Branch" ADD COLUMN "dadataSecretKey" TEXT;

CREATE TABLE "AddressCleanCache" (
    "hash" TEXT NOT NULL,
    "result" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AddressCleanCache_pkey" PRIMARY KEY ("hash")
);
