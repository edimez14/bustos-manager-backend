CREATE TABLE "EditorialPreset" (
  "id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "kind" "ContentKind" NOT NULL,
  "version" INTEGER NOT NULL,
  "schemaVersion" INTEGER NOT NULL,
  "blocks" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EditorialPreset_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "EditorialPreset_kind_name_version_key" ON "EditorialPreset"("kind", "name", "version");
CREATE INDEX "EditorialPreset_kind_createdAt_idx" ON "EditorialPreset"("kind", "createdAt");

ALTER TABLE "MediaUse" ADD COLUMN "presetId" UUID;
ALTER TABLE "MediaUse" DROP CONSTRAINT "MediaUse_exactly_one_parent_check";
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_exactly_one_parent_check" CHECK (num_nonnulls("revisionId", "draftId", "presetId") = 1);
ALTER TABLE "MediaUse" ADD CONSTRAINT "MediaUse_presetId_fkey" FOREIGN KEY ("presetId") REFERENCES "EditorialPreset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "MediaUse_presetId_location_key" ON "MediaUse"("presetId", "location");
