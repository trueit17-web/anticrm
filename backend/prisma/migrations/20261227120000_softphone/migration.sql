ALTER TABLE "Branch" ADD COLUMN "softphoneEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Branch" ADD COLUMN "recordingDays" INTEGER NOT NULL DEFAULT 30;

CREATE TABLE "TelephonyAccount" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL DEFAULT 0,
    "server" TEXT NOT NULL DEFAULT '',
    "transport" TEXT NOT NULL DEFAULT 'udp',
    "login" TEXT NOT NULL DEFAULT '',
    "secret" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TelephonyAccount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TelephonyAccount_branchId_userId_key" ON "TelephonyAccount"("branchId", "userId");

CREATE TABLE "CallRecord" (
    "id" SERIAL NOT NULL,
    "uid" TEXT NOT NULL,
    "branchId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "contactId" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "answered" BOOLEAN NOT NULL DEFAULT false,
    "recording" TEXT,
    CONSTRAINT "CallRecord_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CallRecord_uid_key" ON "CallRecord"("uid");
CREATE INDEX "CallRecord_branchId_startedAt_idx" ON "CallRecord"("branchId", "startedAt");
CREATE INDEX "CallRecord_userId_startedAt_idx" ON "CallRecord"("userId", "startedAt");
