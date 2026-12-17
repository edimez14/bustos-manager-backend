-- CreateEnum
CREATE TYPE "TaxonomyKind" AS ENUM ('CATEGORY', 'TAG');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ContentKind" ADD VALUE 'PRACTICE_AREA';
ALTER TYPE "ContentKind" ADD VALUE 'PROFILE';
ALTER TYPE "ContentKind" ADD VALUE 'FAQ';

-- CreateTable
CREATE TABLE "Taxonomy" (
    "id" UUID NOT NULL,
    "kind" "TaxonomyKind" NOT NULL,
    "locale" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "Taxonomy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RevisionTaxonomy" (
    "revisionId" UUID NOT NULL,
    "taxonomyId" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "RevisionTaxonomy_pkey" PRIMARY KEY ("revisionId","taxonomyId")
);

-- CreateTable
CREATE TABLE "RevisionAuthor" (
    "revisionId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,

    CONSTRAINT "RevisionAuthor_pkey" PRIMARY KEY ("revisionId","authorId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Taxonomy_kind_locale_slug_key" ON "Taxonomy"("kind", "locale", "slug");

-- CreateIndex
CREATE INDEX "RevisionTaxonomy_taxonomyId_idx" ON "RevisionTaxonomy"("taxonomyId");

-- CreateIndex
CREATE INDEX "RevisionAuthor_authorId_idx" ON "RevisionAuthor"("authorId");

-- AddForeignKey
ALTER TABLE "RevisionTaxonomy" ADD CONSTRAINT "RevisionTaxonomy_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "Revision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RevisionTaxonomy" ADD CONSTRAINT "RevisionTaxonomy_taxonomyId_fkey" FOREIGN KEY ("taxonomyId") REFERENCES "Taxonomy"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RevisionAuthor" ADD CONSTRAINT "RevisionAuthor_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "Revision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RevisionAuthor" ADD CONSTRAINT "RevisionAuthor_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Content"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

