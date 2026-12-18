-- Прозвон: reminder time for CALLBACK contacts.
ALTER TABLE "Contact" ADD COLUMN "callbackAt" TIMESTAMP(3);
