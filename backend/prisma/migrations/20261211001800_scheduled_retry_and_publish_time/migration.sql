ALTER TABLE "PublicationJob" ADD COLUMN "retryAt" TIMESTAMP(3);
ALTER TABLE "Content" ADD COLUMN "publishedAt" TIMESTAMP(3);
UPDATE "Content" AS c SET "publishedAt" = r."createdAt"
FROM "Revision" AS r WHERE r.id = c."publishedRevisionId";
