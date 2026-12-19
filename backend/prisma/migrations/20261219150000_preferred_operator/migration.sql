ALTER TABLE "User" ADD COLUMN "preferredOperator" TEXT;
ALTER TABLE "Contact" ADD COLUMN "operators" TEXT[] DEFAULT ARRAY[]::TEXT[];
