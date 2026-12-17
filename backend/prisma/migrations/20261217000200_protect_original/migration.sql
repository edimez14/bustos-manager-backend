BEGIN;
-- Keep all existing pins, including imports whose first complete snapshot was not #1.
ALTER TABLE "OriginalRevision" DROP CONSTRAINT "OriginalRevision_contentId_sequence_fkey",
  ADD CONSTRAINT "OriginalRevision_contentId_sequence_fkey"
  FOREIGN KEY ("contentId",sequence) REFERENCES "Revision"("contentId",sequence)
  ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION reject_original_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El original es de solo lectura' USING ERRCODE='23514';
END $$;
CREATE TRIGGER protect_pin BEFORE UPDATE OR DELETE ON "OriginalRevision"
  FOR EACH ROW EXECUTE FUNCTION reject_original_change();
CREATE TRIGGER protect_truncate BEFORE TRUNCATE ON "OriginalRevision"
  EXECUTE FUNCTION reject_original_change();
CREATE FUNCTION guard_original_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM "OriginalRevision" WHERE "contentId"=OLD."contentId" AND sequence=OLD.sequence) THEN
    RAISE EXCEPTION 'La revisión original es de solo lectura' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_revision BEFORE UPDATE OR DELETE ON "Revision"
  FOR EACH ROW EXECUTE FUNCTION guard_original_revision();

CREATE FUNCTION guard_original_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE prior uuid; following uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN prior:=OLD."revisionId"; END IF;
  IF TG_OP <> 'DELETE' THEN following:=NEW."revisionId"; END IF;
  IF (prior IS NOT NULL OR following IS NOT NULL) AND EXISTS (
    SELECT FROM "Revision" r JOIN "OriginalRevision" o USING ("contentId",sequence)
    WHERE r.id IN (prior,following)
  ) THEN
    RAISE EXCEPTION 'Los recursos de la revisión original son de solo lectura' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_original_media BEFORE INSERT OR UPDATE OR DELETE ON "MediaUse"
  FOR EACH ROW EXECUTE FUNCTION guard_original_link();
CREATE TRIGGER protect_original_taxonomy BEFORE INSERT OR UPDATE OR DELETE ON "RevisionTaxonomy"
  FOR EACH ROW EXECUTE FUNCTION guard_original_link();
CREATE TRIGGER protect_original_author BEFORE INSERT OR UPDATE OR DELETE ON "RevisionAuthor"
  FOR EACH ROW EXECUTE FUNCTION guard_original_link();

CREATE FUNCTION pin_first_page() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO "OriginalRevision" ("contentId",sequence)
    SELECT NEW.id,sequence FROM "Revision" WHERE id=NEW."publishedRevisionId" AND "contentId"=NEW.id
    ON CONFLICT ("contentId") DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER pin_page AFTER UPDATE OF "publishedRevisionId" ON "Content"
  FOR EACH ROW WHEN (NEW.kind IN ('PAGE','SITE_SETTINGS') AND NEW."publishedRevisionId" IS NOT NULL AND OLD."publishedRevisionId" IS NULL)
  EXECUTE FUNCTION pin_first_page();
DO $$ BEGIN IF EXISTS(SELECT FROM pg_roles WHERE rolname = 'bustos_cms_app') THEN REVOKE INSERT, UPDATE, DELETE ON "OriginalRevision" FROM bustos_cms_app; END IF; END $$;
COMMIT;
