import { guestPermissionBit } from '../../../packages/contracts/src/guest-access';

const canComment = guestPermissionBit('can_comment');

// Correlated against a single gallery page: both thread indexes start with
// (invite_id,album_id,photo_id,version_id). Match the guest thread's read
// boundary, not the photographer's cross-invitation album review totals.
export const visibleGuestCommentCountSql = `CASE
  WHEN gs.comment_owner_scope AND (gs.permissions_mask & ${canComment})=${canComment}
    AND EXISTS (SELECT 1 FROM guest_comment_eligible_versions ev
      WHERE ev.version_id=v.id AND ev.photo_id=p.id AND ev.album_id=gs.album_id
        AND ev.project_id=gs.project_id AND ev.workspace_id=gs.workspace_id)
  THEN (SELECT COUNT(*) FROM guest_comments c
    JOIN comment_processing_snapshots ps ON ps.comment_id=c.id
      AND ps.workspace_id=c.workspace_id AND ps.project_id=c.project_id
      AND ps.album_id=c.album_id AND ps.invite_id=c.invite_id
      AND ps.photo_id=c.photo_id AND ps.version_id=c.version_id
    WHERE c.invite_id=gs.invite_id AND c.album_id=gs.album_id AND c.photo_id=p.id
      AND c.version_id=v.id AND c.workspace_id=gs.workspace_id AND c.project_id=gs.project_id
      AND c.state!='deleted')
    + (SELECT COUNT(*) FROM owner_comment_replies r
      WHERE r.invite_id=gs.invite_id AND r.album_id=gs.album_id AND r.photo_id=p.id
        AND r.version_id=v.id AND r.workspace_id=gs.workspace_id AND r.project_id=gs.project_id
        AND r.state!='deleted')
END`;
