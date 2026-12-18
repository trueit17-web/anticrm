-- Прозвон: ЛЭП / Скип сразу / Опер outcomes and «Отложить».
ALTER TYPE "ContactStatus" ADD VALUE 'LEP';
ALTER TYPE "ContactStatus" ADD VALUE 'SKIP_IMMEDIATE';
ALTER TYPE "ContactStatus" ADD VALUE 'OPER';
ALTER TABLE "Contact" ADD COLUMN "postponedAt" TIMESTAMP(3);
