import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';

it('backfills existing content and keeps short locators immutable after deletion', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(
      "CREATE TABLE albums(id TEXT PRIMARY KEY); CREATE TABLE photos(id TEXT PRIMARY KEY); INSERT INTO albums VALUES ('album-b'),('album-a'); INSERT INTO photos VALUES ('photo-a')",
    );
    db.exec(
      readFileSync('apps/worker/migrations/0077_content_link_ids.sql', 'utf8'),
    );
    const rows = () =>
      db
        .prepare('SELECT id,kind,resource_id FROM content_link_ids ORDER BY id')
        .all();
    expect(rows()).toEqual([
      { id: 1, kind: 'album', resource_id: 'album-a' },
      { id: 2, kind: 'album', resource_id: 'album-b' },
      { id: 3, kind: 'photo', resource_id: 'photo-a' },
    ]);
    db.exec(
      "INSERT INTO photos VALUES ('photo-b'); DELETE FROM photos WHERE id='photo-a'; INSERT INTO photos VALUES ('photo-c')",
    );
    expect(rows().map((row) => row.id)).toEqual([1, 2, 3, 4, 5]);
    expect(() =>
      db.exec("UPDATE content_link_ids SET resource_id='other' WHERE id=3"),
    ).toThrow(/IMMUTABLE_CONTENT_LINK/);
    expect(() => db.exec('DELETE FROM content_link_ids WHERE id=3')).toThrow(
      /IMMUTABLE_CONTENT_LINK/,
    );
    expect(() =>
      db.exec(
        "INSERT OR REPLACE INTO content_link_ids(id,kind,resource_id) VALUES(3,'photo','other')",
      ),
    ).toThrow(/IMMUTABLE_CONTENT_LINK/);
    expect(
      db
        .prepare("SELECT id FROM content_link_ids WHERE resource_id='photo-a'")
        .get(),
    ).toEqual({ id: 3 });
    expect(
      db
        .prepare("SELECT id FROM content_link_ids WHERE resource_id='photo-c'")
        .get(),
    ).toEqual({ id: 5 });
  } finally {
    db.close();
  }
});
