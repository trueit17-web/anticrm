-- Прозвон: per-branch switch for automatic region call windows.
ALTER TABLE "Branch" ADD COLUMN "callWindowsEnabled" BOOLEAN NOT NULL DEFAULT true;
