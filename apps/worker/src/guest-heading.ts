import { guestAlbumHeadingSchema } from '../../../packages/contracts/src/guest-heading';
import { D1GuestAccessResolver, GuestAccessDenied } from './guest-access';
import { galleryContentLinks } from './content-links';

/**
 * Names and chosen cover for the one album the Guest may view. The cover image
 * itself is still fetched through the authorized Guest asset route.
 */
export async function readGuestAlbumHeading(
  db: D1Database,
  secret: string | null,
  albumId: string,
) {
  const access = await new D1GuestAccessResolver(db).album(
    secret,
    albumId,
    'can_view',
  );
  const row = await db
    .prepare(
      `SELECT p.name AS project,w.name AS workspace,a.name AS album,s.photo_id AS photoId,head.version_id AS versionId
       FROM albums a
       JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
       JOIN workspaces w ON w.id=a.workspace_id
       LEFT JOIN album_cover_settings s ON s.album_id=a.id
       LEFT JOIN photo_version_heads head ON head.photo_id=s.photo_id AND head.album_id=a.id AND head.workspace_id=a.workspace_id
       WHERE a.id=?`,
    )
    .bind(albumId)
    .first<{
      project: string;
      workspace: string;
      album: string;
      photoId: string | null;
      versionId: string | null;
    }>();
  if (!row) throw new GuestAccessDenied();
  const related = await db
    .prepare(
      `SELECT a.id,a.name,h.photo_id AS photoId,h.version_id AS versionId
     FROM albums a JOIN guest_invite_albums ia ON ia.album_id=a.id AND ia.project_id=a.project_id AND ia.workspace_id=a.workspace_id
     LEFT JOIN album_cover_settings c ON c.album_id=a.id
     LEFT JOIN photo_version_heads h ON h.album_id=a.id AND h.workspace_id=a.workspace_id
       AND h.photo_id=COALESCE(c.photo_id,(SELECT p.id FROM photos p JOIN photo_version_heads ph ON ph.photo_id=p.id AND ph.album_id=p.album_id
          JOIN photo_assets pa ON pa.version_id=ph.version_id AND pa.asset_kind='preview' AND pa.state='private'
          WHERE p.album_id=a.id AND p.workspace_id=a.workspace_id ORDER BY p.created_at,p.id LIMIT 1))
     WHERE ia.invite_id=? AND a.project_id=? AND a.workspace_id=? AND a.state='active' ORDER BY a.name,a.id LIMIT 24`,
    )
    .bind(access.inviteId, access.projectId, access.workspaceId)
    .all<{
      id: string;
      name: string;
      photoId: string | null;
      versionId: string | null;
    }>();
  const links = await galleryContentLinks(
    db,
    'album',
    related.results.map((a) => a.id),
  );
  const albums = related.results.flatMap((a) => {
    const linkId = links.get(a.id);
    return linkId
      ? [
          {
            id: a.id,
            name: a.name,
            linkId,
            cover:
              a.photoId && a.versionId
                ? { photoId: a.photoId, versionId: a.versionId }
                : null,
          },
        ]
      : [];
  });
  return guestAlbumHeadingSchema.parse({
    ...(albums.length ? { albums } : {}),
    project: row.project,
    ...(albums.length ? { workspace: row.workspace } : {}),
    album: row.album,
    cover:
      row.photoId && row.versionId
        ? { photoId: row.photoId, versionId: row.versionId }
        : null,
  });
}
