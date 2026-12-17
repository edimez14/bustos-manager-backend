ALTER TYPE "MediaStatus" ADD VALUE 'PURGING';

CREATE TABLE "MediaPurge" (
  "mediaId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "leaseUntil" TIMESTAMP(3),
  "leaseToken" UUID,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MediaPurge_pkey" PRIMARY KEY ("mediaId"),
  CONSTRAINT "MediaPurge_mediaId_fkey" FOREIGN KEY ("mediaId") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "MediaPurge_nextAttemptAt_leaseUntil_idx" ON "MediaPurge" ("nextAttemptAt", "leaseUntil");
