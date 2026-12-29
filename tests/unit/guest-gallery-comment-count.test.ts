import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { visibleGuestCommentCountSql } from '../../apps/worker/src/guest-gallery-comment-count';
import { guestPermissionBit } from '../../packages/contracts/src/guest-access';

it('counts only the eligible current-version thread within the invitation, never hidden or deleted feedback', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE guest_comments(id, workspace_id, project_id, album_id, invite_id, photo_id, version_id, state);
      CREATE TABLE owner_comment_replies AS SELECT * FROM guest_comments WHERE 0;
      CREATE TABLE guest_comment_eligible_versions(workspace_id,project_id,album_id,photo_id,version_id);
      INSERT INTO guest_comment_eligible_versions VALUES ('w','p','a','photo','v2');
      INSERT INTO guest_comments VALUES
       (1,'w','p','a','mine','photo','v2','open'),
       (2,'w','p','a','mine','photo','v2','resolved'),
       (3,'w','p','a','mine','photo','v2','deleted'),
       (4,'w','p','a','other','photo','v2','open'),
       (5,'w','p','a','mine','photo','v1','open'),
       (6,'w','p','a','mine','photo','v2','open');
      CREATE TABLE comment_processing_snapshots AS SELECT id AS comment_id, workspace_id,project_id,album_id,invite_id,photo_id,version_id FROM guest_comments WHERE id!=6;
      INSERT INTO owner_comment_replies VALUES
       (7,'w','p','a','mine','photo','v2','open'),
       (8,'w','p','a','other','photo','v2','open'),
       (9,'w','p','a','mine','photo','v2','deleted');
    `);
    const stmt = db.prepare(
      `WITH gs(workspace_id,project_id,album_id,invite_id,permissions_mask,comment_owner_scope) AS (VALUES ('w','p','a',?,?,?)), p(id) AS (VALUES ('photo')), v(id) AS (VALUES (?)) SELECT ${visibleGuestCommentCountSql} AS n FROM gs,p,v`,
    );
    const count = (
      invite: string,
      bit: number,
      owner: number,
      version: string,
    ) => stmt.get(invite, bit, owner, version)?.n;
    const grant = guestPermissionBit('can_comment');
    expect(count('mine', grant, 1, 'v2')).toBe(3);
    expect(count('other', grant, 1, 'v2')).toBe(2);
    expect(count('empty', grant, 1, 'v2')).toBe(0);
    expect(count('mine', 0, 1, 'v2')).toBeNull();
    expect(count('mine', grant, 0, 'v2')).toBeNull();
    expect(count('mine', grant, 1, 'v1')).toBeNull();
  } finally {
    db.close();
  }
});
