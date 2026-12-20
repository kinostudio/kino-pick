import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { D1GuestAccessResolver, GuestAccessDenied } from './guest-access';

/**
 * Names and chosen cover for the one album the Guest may view. The cover image
 * itself is still fetched through the authorized Guest asset route.
 */
export async function readGuestAlbumHeading(
  db: D1Database,
  secret: string | null,
  albumId: string,
) {
  await new D1GuestAccessResolver(db).album(secret, albumId, 'can_view');
  const row = await db
    .prepare(
      `SELECT p.name AS project,a.name AS album,s.photo_id AS photoId,head.version_id AS versionId
       FROM albums a
       JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
       LEFT JOIN album_cover_settings s ON s.album_id=a.id
       LEFT JOIN photo_version_heads head ON head.photo_id=s.photo_id AND head.album_id=a.id AND head.workspace_id=a.workspace_id
       WHERE a.id=?`,
    )
    .bind(albumId)
    .first<{
      project: string;
      album: string;
      photoId: string | null;
      versionId: string | null;
    }>();
  if (!row) throw new GuestAccessDenied();
  return guestAlbumHeadingSchema.parse({
    project: row.project,
    album: row.album,
    cover:
      row.photoId && row.versionId
        ? { photoId: row.photoId, versionId: row.versionId }
        : null,
  });
}
