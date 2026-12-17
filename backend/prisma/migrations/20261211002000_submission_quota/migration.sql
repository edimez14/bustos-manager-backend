CREATE TABLE "SubmissionQuota" (
  "key" TEXT PRIMARY KEY,
  "count" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "SubmissionQuota_expiresAt_idx" ON "SubmissionQuota" ("expiresAt");
