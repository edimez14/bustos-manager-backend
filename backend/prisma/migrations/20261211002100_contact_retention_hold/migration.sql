ALTER TABLE "Submission" ADD COLUMN "retentionHold" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "Submission_retentionHold_createdAt_id_idx" ON "Submission" ("retentionHold", "createdAt", "id");
