CREATE TABLE "ContentImport" (
  "source" TEXT NOT NULL,
  "originId" TEXT NOT NULL,
  "contentId" UUID NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "manifest" JSONB NOT NULL,
  "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("source", "originId"),
  CONSTRAINT "ContentImport_contentId_fkey" FOREIGN KEY ("contentId")
    REFERENCES "Content"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ContentImport_contentId_key" ON "ContentImport" ("contentId");
