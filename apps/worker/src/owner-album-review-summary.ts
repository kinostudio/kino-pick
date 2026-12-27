import { z } from 'zod';
import { WorkspaceFailure } from './workspaces';

const pageSize = 200;
type SummaryRow = {
  hasSubmission: number;
  hasShare: number;
  validCursor: number;
  photoId: string | null;
  selected: number;
  commentCount: number;
  delivered: number;
};

/** A photo-level Owner projection. The album, session and indicators are read in one snapshot. */
export async function readOwnerAlbumReviewSummary(
  db: D1Database,
  actorId: string,
  sessionId: string,
  albumId: string,
  cursor?: string,
) {
  const album = z.uuid().parse(albumId);
  const after = cursor === undefined ? '' : z.uuid().parse(cursor);
  const query = (includeAlbumFeedback: boolean) =>
    db
      .prepare(
        `WITH authorized AS MATERIALIZED (
        SELECT a.id AS album_id, a.workspace_id, a.project_id, a.state AS album_state,
               p.status AS project_status, o.user_id AS owner_id
        FROM albums a
        JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
        JOIN workspaces w ON w.id=a.workspace_id
        JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1
        JOIN owner_sessions s ON s.userId=o.user_id AND s.id=?
          AND s.expiresAt>unixepoch('subsec')*1000
        WHERE a.id=? AND o.user_id=? AND a.state NOT IN ('deleting','deleted')
          AND p.status NOT IN ('deleting','deleted')
      ), scoped_invites AS MATERIALIZED (
        SELECT i.id, i.permissions_mask, i.expires_at_ms
        FROM authorized a CROSS JOIN guest_invites i ON i.workspace_id=a.workspace_id
          AND i.project_id=a.project_id AND i.created_by=a.owner_id
        CROSS JOIN guest_invite_albums ia ON ia.invite_id=i.id AND ia.album_id=a.album_id
          AND ia.workspace_id=a.workspace_id AND ia.project_id=a.project_id
        JOIN guest_invite_seals seal ON seal.invite_id=i.id
      ), private_rounds AS MATERIALIZED (
        SELECT r.invite_id, r.guest_id, r.album_id, r.round_no, r.status
        FROM scoped_invites i CROSS JOIN authorized a
        CROSS JOIN guest_selection_round_state r ON r.invite_id=i.id AND r.album_id=a.album_id
      ), shared_rounds AS MATERIALIZED (
        SELECT review.id AS review_id, r.round_no, r.status
        FROM authorized a CROSS JOIN shared_reviews review ON review.album_id=a.album_id
          AND review.workspace_id=a.workspace_id AND review.project_id=a.project_id
        JOIN shared_review_seals seal ON seal.review_id=review.id
        JOIN shared_review_rounds r ON r.review_id=review.id
          AND r.round_no=(SELECT max(current.round_no) FROM shared_review_rounds current
                         WHERE current.review_id=review.id)
      ), summary AS MATERIALIZED (
        SELECT EXISTS (
          SELECT 1 FROM private_rounds r JOIN guest_selection_submissions sub
            ON sub.invite_id=r.invite_id AND sub.guest_id=r.guest_id
            AND sub.album_id=r.album_id AND sub.round_no=r.round_no
          JOIN guest_selection_submission_seals seal ON seal.submission_id=sub.id
          WHERE r.status='submitted'
          UNION ALL
          SELECT 1 FROM shared_rounds r JOIN shared_review_submissions sub
            ON sub.review_id=r.review_id AND sub.round_no=r.round_no
          JOIN shared_review_submission_seals seal ON seal.submission_id=sub.id
          WHERE r.status='submitted'
        ) AS hasSubmission,
        (a.album_state='active' AND a.project_status<>'archived' AND EXISTS (
          SELECT 1 FROM scoped_invites i WHERE (i.permissions_mask&1)=1
            AND i.expires_at_ms>unixepoch('subsec')*1000
            AND NOT EXISTS (SELECT 1 FROM guest_invite_revocations rev WHERE rev.invite_id=i.id)
        )) AS hasShare,
        (?4='' OR EXISTS (SELECT 1 FROM photos p WHERE p.id=?4 AND p.album_id=a.album_id
         AND p.workspace_id=a.workspace_id AND p.project_id=a.project_id)) AS validCursor
        FROM authorized a
      ), photo_page AS MATERIALIZED (
        SELECT p.id FROM photos p INDEXED BY photos_assisted_catalog_scope_id
        WHERE p.workspace_id=(SELECT workspace_id FROM authorized)
          AND p.project_id=(SELECT project_id FROM authorized)
          AND p.album_id=(SELECT album_id FROM authorized)
          AND p.id>?4 ORDER BY p.id LIMIT ${pageSize + 1}
      )
      SELECT s.hasSubmission, s.hasShare, s.validCursor, p.id AS photoId,
        EXISTS (
          SELECT 1 FROM private_rounds r CROSS JOIN guest_selection_state pick
            ON pick.invite_id=r.invite_id AND pick.guest_id=r.guest_id AND pick.photo_id=p.id
            AND pick.album_id=a.album_id
          UNION ALL
          SELECT 1 FROM shared_rounds r CROSS JOIN shared_review_state pick
            ON pick.review_id=r.review_id AND pick.photo_id=p.id AND pick.album_id=a.album_id
          WHERE pick.selected=1
        ) AS selected,
        ((SELECT count(*) FROM scoped_invites i CROSS JOIN guest_comments c
           ON c.invite_id=i.id AND c.album_id=a.album_id AND c.photo_id=p.id
           WHERE c.state<>'deleted')
        + (SELECT count(*) FROM scoped_invites i CROSS JOIN owner_comment_replies c
             ON c.invite_id=i.id AND c.album_id=a.album_id AND c.photo_id=p.id
             WHERE c.state<>'deleted')
        ${
          includeAlbumFeedback
            ? `+ (SELECT count(*) FROM album_owner_feedback f WHERE f.album_id=a.album_id
             AND f.photo_id=p.id AND f.kind='comment' AND f.state<>'deleted')`
            : ''
        }) AS commentCount,
        EXISTS (SELECT 1 FROM audit_events d INDEXED BY audit_owner_history_photo_time
          WHERE d.workspace_id=a.workspace_id AND d.project_id=a.project_id
            AND d.album_id=a.album_id AND d.photo_id=p.id AND d.actor_id=a.owner_id
            AND d.action='delivery.published' AND NOT EXISTS (
              SELECT 1 FROM audit_events revoked INDEXED BY audit_owner_history_photo_time
              WHERE revoked.workspace_id=d.workspace_id AND revoked.project_id=d.project_id
                AND revoked.album_id=d.album_id AND revoked.photo_id=d.photo_id
                AND revoked.action='delivery.revoked'
                AND CASE WHEN json_valid(revoked.after_json)
                         THEN json_extract(revoked.after_json,'$.deliveryId') END=d.event_id
            )) AS delivered
      FROM authorized a CROSS JOIN summary s LEFT JOIN photo_page p ON s.validCursor=1
      ORDER BY p.id`,
      )
      .bind(sessionId, album, actorId, after)
      .all<SummaryRow>();
  let rows;
  try {
    rows = await query(true);
  } catch (error) {
    // Preview and compatibility environments can still use the pre-0071 schema.
    const cause = error instanceof Error ? error.cause : undefined;
    if (
      !/no such table: (?:main\.)?album_owner_feedback\b/i.test(
        `${error} ${cause}`,
      )
    )
      throw error;
    rows = await query(false);
  }

  const first = rows.results[0];
  if (!first) throw new WorkspaceFailure('NOT_FOUND', 404);
  if (!first.validCursor) throw new WorkspaceFailure('INVALID_CURSOR', 400);
  const page = rows.results.slice(0, pageSize);
  const photos = Object.fromEntries(
    page.flatMap((row) =>
      row.photoId && (row.selected || row.commentCount || row.delivered)
        ? [
            [
              row.photoId,
              {
                selected: row.selected === 1,
                commentCount: row.commentCount,
                delivered: row.delivered === 1,
              },
            ],
          ]
        : [],
    ),
  );
  return {
    hasSubmission: first.hasSubmission === 1,
    hasShare: first.hasShare === 1,
    photos,
    nextCursor: rows.results.length > pageSize ? page.at(-1)!.photoId : null,
  };
}
