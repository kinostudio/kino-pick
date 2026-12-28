-- Short public navigation identifiers are locators, never credentials.
-- Existing UUIDs and all ACL/storage relationships stay unchanged.
-- AUTOINCREMENT prevents a deleted object's URL being reassigned.
CREATE TABLE content_link_ids (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('album', 'photo')),
  resource_id TEXT NOT NULL,
  UNIQUE(kind, resource_id)
);

INSERT INTO content_link_ids(kind, resource_id)
SELECT 'album', id FROM albums ORDER BY id;
INSERT INTO content_link_ids(kind, resource_id)
SELECT 'photo', id FROM photos ORDER BY id;

CREATE TRIGGER content_link_album_created
AFTER INSERT ON albums
BEGIN
  INSERT OR IGNORE INTO content_link_ids(kind, resource_id) VALUES ('album', NEW.id);
END;
CREATE TRIGGER content_link_photo_created
AFTER INSERT ON photos
BEGIN
  INSERT OR IGNORE INTO content_link_ids(kind, resource_id) VALUES ('photo', NEW.id);
END;
CREATE TRIGGER content_link_id_no_update BEFORE UPDATE ON content_link_ids
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_CONTENT_LINK'); END;
CREATE TRIGGER content_link_id_no_delete BEFORE DELETE ON content_link_ids
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_CONTENT_LINK'); END;

CREATE TRIGGER content_link_id_no_replace BEFORE INSERT ON content_link_ids
WHEN EXISTS (SELECT 1 FROM content_link_ids WHERE id=NEW.id OR (kind=NEW.kind AND resource_id=NEW.resource_id))
BEGIN SELECT RAISE(ABORT, 'IMMUTABLE_CONTENT_LINK'); END;
