ALTER TABLE "Media" ADD COLUMN "width" INTEGER, ADD COLUMN "height" INTEGER;
ALTER TABLE "Media" ADD CONSTRAINT "Media_dimensions_check" CHECK (
  ("width" IS NULL AND "height" IS NULL)
  OR ("width" IS NOT NULL AND "height" IS NOT NULL AND "width" > 0 AND "height" > 0)
);
