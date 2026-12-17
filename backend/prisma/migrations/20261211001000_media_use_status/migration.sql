CREATE FUNCTION enforce_referencable_media() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE current_status "MediaStatus";
BEGIN
  SELECT status INTO current_status
    FROM "Media" WHERE id = NEW."mediaId"
    FOR SHARE;
  IF current_status IS DISTINCT FROM 'READY' THEN
    RAISE EXCEPTION 'Media must be ready when referenced' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER media_use_requires_ready
BEFORE INSERT OR UPDATE OF "mediaId" ON "MediaUse"
FOR EACH ROW EXECUTE FUNCTION enforce_referencable_media();
