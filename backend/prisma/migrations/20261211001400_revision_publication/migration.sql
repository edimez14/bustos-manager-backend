ALTER TABLE "Revision" ADD COLUMN "createdById" UUID;
ALTER TABLE "MediaUse" ADD COLUMN "exposed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_exposed_revision_check" CHECK (NOT exposed OR "revisionId" IS NOT NULL);
REVOKE UPDATE, DELETE ON TABLE "Revision" FROM bustos_cms_app;
