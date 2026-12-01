-- Pictures in chat messages: a file may stay out of the channel's file list.
ALTER TABLE "file_objects" ADD COLUMN "listed" BOOLEAN NOT NULL DEFAULT true;

-- Only plain pictures may be hidden from the list (documents always stay visible and auditable).
ALTER TABLE "file_objects"
  ADD CONSTRAINT file_objects_unlisted_images_only
  CHECK ("listed" OR ("mime_type" IN ('image/png', 'image/jpeg', 'image/webp') AND NOT "confidential"));

-- A file is attached to at most one message, once, by its own uploader, in the same channel.
CREATE OR REPLACE FUNCTION file_objects_attach_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  m RECORD;
BEGIN
  IF NEW."message_id" IS NOT DISTINCT FROM OLD."message_id" THEN
    RETURN NEW;
  END IF;
  IF NEW."message_id" IS NULL THEN
    -- The message was purged (ON DELETE SET NULL).
    RETURN NEW;
  END IF;
  IF OLD."message_id" IS NOT NULL THEN
    RAISE EXCEPTION 'file is already attached to a message';
  END IF;
  SELECT "channel_id", "sender_id" INTO m FROM "messages" WHERE "id" = NEW."message_id";
  IF m IS NULL OR m."channel_id" IS DISTINCT FROM NEW."channel_id" OR m."sender_id" <> NEW."uploader_id" THEN
    RAISE EXCEPTION 'file and message do not match';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER file_objects_attach_guard
  BEFORE UPDATE OF "message_id" ON "file_objects"
  FOR EACH ROW EXECUTE FUNCTION file_objects_attach_guard();

CREATE INDEX "file_objects_message_id_idx" ON "file_objects" ("message_id");
