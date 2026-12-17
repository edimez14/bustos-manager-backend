CREATE TABLE "DraftTaxonomy" (
  "draftId" UUID NOT NULL REFERENCES "Draft"("contentId") ON DELETE CASCADE,
  "taxonomyId" UUID NOT NULL REFERENCES "Taxonomy"("id") ON DELETE RESTRICT,
  PRIMARY KEY ("draftId", "taxonomyId")
);
CREATE INDEX "DraftTaxonomy_taxonomyId_idx" ON "DraftTaxonomy" ("taxonomyId");
