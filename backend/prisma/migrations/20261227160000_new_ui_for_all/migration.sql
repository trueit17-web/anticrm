ALTER TABLE "User" ALTER COLUMN "uiVersion" SET DEFAULT 'new';
UPDATE "User" SET "uiVersion" = 'new' WHERE "uiVersion" <> 'new';
