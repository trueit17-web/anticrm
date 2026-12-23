ALTER TABLE "User" ALTER COLUMN "depositKind" SET DEFAULT 'expected2025';
ALTER TABLE "User" ALTER COLUMN "depositMin" SET DEFAULT 3000000;
UPDATE "User" SET "depositKind" = 'expected2025', "depositMin" = 3000000;
