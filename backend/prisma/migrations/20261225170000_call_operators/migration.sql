-- Several carriers can be switched on for «Звонить!»; empty = all of them.
ALTER TABLE "User" ADD COLUMN "callOperators" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
UPDATE "User" SET "callOperators" = ARRAY["preferredOperator"] WHERE "preferredOperator" IN ('МТС', 'МегаФон', 'Tele2');
ALTER TABLE "User" DROP COLUMN "preferredOperator";
