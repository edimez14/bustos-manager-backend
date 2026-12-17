CREATE TABLE "OriginalRevision" (
 "contentId" UUID PRIMARY KEY,
 "sequence" INTEGER NOT NULL,
 UNIQUE ("contentId","sequence"),
 FOREIGN KEY ("contentId","sequence") REFERENCES "Revision"("contentId","sequence") ON DELETE CASCADE ON UPDATE CASCADE
);
