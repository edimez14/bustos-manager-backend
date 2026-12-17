ALTER TABLE "Draft" ADD COLUMN "authorId" UUID;
ALTER TABLE "Draft" ADD CONSTRAINT "Draft_authorId_fkey"
FOREIGN KEY ("authorId") REFERENCES "Content"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "Draft_authorId_idx" ON "Draft" ("authorId");
