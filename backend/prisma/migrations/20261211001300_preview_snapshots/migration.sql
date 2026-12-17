CREATE TABLE "PreviewSnapshot" (
  "id" UUID NOT NULL,
  "origin" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "document" JSONB NOT NULL,
  CONSTRAINT "PreviewSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PreviewSnapshot_expiresAt_idx" ON "PreviewSnapshot"("expiresAt");

ALTER TABLE "MediaUse" ADD COLUMN "previewId" UUID;
ALTER TABLE "MediaUse" DROP CONSTRAINT "MediaUse_exactly_one_parent_check";
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_exactly_one_parent_check"
  CHECK (num_nonnulls("revisionId", "draftId", "presetId", "previewId") = 1);
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_previewId_fkey" FOREIGN KEY ("previewId") REFERENCES "PreviewSnapshot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "MediaUse_previewId_location_key" ON "MediaUse"("previewId", "location");
