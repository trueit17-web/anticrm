ALTER TABLE "TelephonyAccount" ADD COLUMN "name" TEXT NOT NULL DEFAULT '';
DROP INDEX "TelephonyAccount_branchId_userId_key";
CREATE UNIQUE INDEX "TelephonyAccount_branchId_userId_name_key" ON "TelephonyAccount"("branchId", "userId", "name");
