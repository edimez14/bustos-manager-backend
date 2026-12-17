ALTER TABLE "Draft" ADD COLUMN "pendingRouteId" UUID;
ALTER TABLE "Draft" ADD CONSTRAINT "Draft_pendingRouteId_fkey"
  FOREIGN KEY ("pendingRouteId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Draft_pendingRouteId_key" ON "Draft" ("pendingRouteId");
