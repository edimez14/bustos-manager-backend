-- CreateEnum
CREATE TYPE "LinkCheckStatus" AS ENUM ('OK', 'BROKEN', 'INDETERMINATE');

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" BIGSERIAL NOT NULL,
    "actorId" UUID,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "correlation" TEXT,
    "result" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Redirect" (
    "sourceId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Redirect_pkey" PRIMARY KEY ("sourceId")
);

-- CreateTable
CREATE TABLE "LinkCheck" (
    "id" BIGSERIAL NOT NULL,
    "sourcePath" TEXT NOT NULL,
    "targetUrl" TEXT NOT NULL,
    "status" "LinkCheckStatus" NOT NULL,
    "httpStatus" INTEGER,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LinkCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuditEvent_createdAt_id_idx" ON "AuditEvent"("createdAt", "id");

-- CreateIndex
CREATE INDEX "AuditEvent_actorId_createdAt_idx" ON "AuditEvent"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_entityType_entityId_createdAt_idx" ON "AuditEvent"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "Redirect_targetId_idx" ON "Redirect"("targetId");

-- CreateIndex
CREATE INDEX "LinkCheck_sourcePath_checkedAt_idx" ON "LinkCheck"("sourcePath", "checkedAt");

-- CreateIndex
CREATE INDEX "LinkCheck_status_checkedAt_idx" ON "LinkCheck"("status", "checkedAt");

-- AddForeignKey
ALTER TABLE "Redirect" ADD CONSTRAINT "Redirect_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Redirect" ADD CONSTRAINT "Redirect_targetId_fkey" FOREIGN KEY ("targetId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


CREATE UNIQUE INDEX "Route_locale_normalized_path_key"
  ON "Route" (lower(locale), COALESCE(NULLIF(rtrim(path, '/'), ''), '/'));
ALTER TABLE "Redirect" ADD CONSTRAINT "Redirect_distinct_endpoints_check"
  CHECK ("sourceId" <> "targetId");
REVOKE UPDATE, DELETE ON TABLE "AuditEvent" FROM bustos_cms_app;
