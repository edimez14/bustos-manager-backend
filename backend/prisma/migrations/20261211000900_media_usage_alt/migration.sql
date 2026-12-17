ALTER TABLE "MediaUse" ADD COLUMN "altOverride" TEXT, ADD COLUMN "decorative" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_decorative_alt_check"
  CHECK (NOT "decorative" OR "altOverride" IS NULL);
