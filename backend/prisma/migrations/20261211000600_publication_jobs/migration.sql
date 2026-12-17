-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('PENDING', 'PUBLISHED', 'CANCELLED', 'FAILED');

-- CreateTable
CREATE TABLE "PublicationJob" (
    "id" UUID NOT NULL,
    "contentId" UUID NOT NULL,
    "revisionId" UUID NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "status" "PublicationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "PublicationJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Outbox" (
    "id" UUID NOT NULL,
    "eventKey" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMP(3),
    "leaseToken" UUID,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PublicationJob_idempotencyKey_key" ON "PublicationJob"("idempotencyKey");

-- CreateIndex
CREATE INDEX "PublicationJob_status_dueAt_id_idx" ON "PublicationJob"("status", "dueAt", "id");

-- CreateIndex
CREATE INDEX "PublicationJob_contentId_revisionId_idx" ON "PublicationJob"("contentId", "revisionId");

-- CreateIndex
CREATE UNIQUE INDEX "Outbox_eventKey_key" ON "Outbox"("eventKey");

-- CreateIndex
CREATE INDEX "Outbox_deliveredAt_failedAt_availableAt_idx" ON "Outbox"("deliveredAt", "failedAt", "availableAt");

-- AddForeignKey
ALTER TABLE "PublicationJob" ADD CONSTRAINT "PublicationJob_contentId_revisionId_fkey" FOREIGN KEY ("contentId", "revisionId") REFERENCES "Revision"("contentId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE UNIQUE INDEX "PublicationJob_one_pending_per_content"
  ON "PublicationJob" ("contentId") WHERE status = 'PENDING';
