-- Which branch a Прозвон change was made in, so its admins can see it.
ALTER TABLE "AdminChangeLog" ADD COLUMN "branchId" INTEGER;
