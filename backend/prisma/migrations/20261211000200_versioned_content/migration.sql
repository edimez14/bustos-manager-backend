-- CreateEnum
CREATE TYPE "ContentKind" AS ENUM ('PAGE', 'ARTICLE', 'SITE_SETTINGS');

-- CreateTable
CREATE TABLE "Content" (
    "id" UUID NOT NULL,
    "locale" TEXT NOT NULL,
    "kind" "ContentKind" NOT NULL,
    "publishedRevisionId" UUID,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Content_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Revision" (
    "id" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "blocks" JSONB NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Revision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Draft" (
    "contentId" UUID NOT NULL,
    "baseRevisionId" UUID,
    "lockVersion" INTEGER NOT NULL DEFAULT 1,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "blocks" JSONB NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Draft_pkey" PRIMARY KEY ("contentId")
);

-- CreateTable
CREATE TABLE "Route" (
    "id" UUID NOT NULL,
    "locale" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "contentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Route_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Content_kind_locale_archivedAt_idx" ON "Content"("kind", "locale", "archivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Content_id_publishedRevisionId_key" ON "Content"("id", "publishedRevisionId");

-- CreateIndex
CREATE UNIQUE INDEX "Revision_contentId_id_key" ON "Revision"("contentId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Revision_contentId_sequence_key" ON "Revision"("contentId", "sequence");

-- CreateIndex
CREATE INDEX "Draft_contentId_baseRevisionId_idx" ON "Draft"("contentId", "baseRevisionId");

-- CreateIndex
CREATE INDEX "Route_contentId_idx" ON "Route"("contentId");

-- CreateIndex
CREATE UNIQUE INDEX "Route_locale_path_key" ON "Route"("locale", "path");

-- AddForeignKey
ALTER TABLE "Content" ADD CONSTRAINT "Content_id_publishedRevisionId_fkey" FOREIGN KEY ("id", "publishedRevisionId") REFERENCES "Revision"("contentId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Revision" ADD CONSTRAINT "Revision_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Draft" ADD CONSTRAINT "Draft_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Draft" ADD CONSTRAINT "Draft_contentId_baseRevisionId_fkey" FOREIGN KEY ("contentId", "baseRevisionId") REFERENCES "Revision"("contentId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "Route" ADD CONSTRAINT "Route_contentId_fkey" FOREIGN KEY ("contentId") REFERENCES "Content"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

