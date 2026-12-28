import {
  albumSchema,
  type Album,
} from '../../../packages/contracts/src/projects';
import { parseContentLinkCode } from '../../../packages/contracts/src/content-links';
import { D1GuestAccessResolver, GuestAccessDenied } from './guest-access';
import { WorkspaceFailure } from './workspaces';

export type ContentLinkKind = 'album' | 'photo';
type ResolvedLink = {
  projectId: string;
  albumId: string;
  photoId: string | null;
  albumLinkId: number;
  photoLinkId: number | null;
};

const lookup = (kind: ContentLinkKind) =>
  kind === 'photo'
    ? `SELECT a.project_id AS projectId,a.id AS albumId,p.id AS photoId,al.id AS albumLinkId,l.id AS photoLinkId FROM content_link_ids l JOIN photos p ON p.id=l.resource_id JOIN albums a ON a.id=p.album_id AND a.workspace_id=p.workspace_id AND a.project_id=p.project_id JOIN content_link_ids al ON al.kind='album' AND al.resource_id=a.id JOIN workspaces w ON w.id=a.workspace_id JOIN projects pr ON pr.id=a.project_id AND pr.workspace_id=a.workspace_id WHERE l.kind='photo' AND l.id=? AND a.state NOT IN ('deleting','deleted') AND pr.status NOT IN ('deleting','deleted')`
    : `SELECT a.project_id AS projectId,a.id AS albumId,NULL AS photoId,l.id AS albumLinkId,NULL AS photoLinkId FROM content_link_ids l JOIN albums a ON a.id=l.resource_id JOIN workspaces w ON w.id=a.workspace_id JOIN projects pr ON pr.id=a.project_id AND pr.workspace_id=a.workspace_id WHERE l.kind='album' AND l.id=? AND a.state NOT IN ('deleting','deleted') AND pr.status NOT IN ('deleting','deleted')`;

export async function resolveContentLink(
  db: D1Database,
  kind: ContentLinkKind,
  code: string,
  owner?: string,
): Promise<ResolvedLink | null> {
  const id = parseContentLinkCode(code);
  if (id === null) return null;
  const result = owner
    ? await db
        .prepare(lookup(kind) + ' AND w.owner_user_id=?')
        .bind(id, owner)
        .first<ResolvedLink>()
    : await db.prepare(lookup(kind)).bind(id).first<ResolvedLink>();
  return result;
}

export async function ownerContentLink(
  db: D1Database,
  owner: string,
  kind: ContentLinkKind,
  code: string,
) {
  const link = await resolveContentLink(db, kind, code, owner);
  if (!link) throw new WorkspaceFailure('NOT_FOUND', 404);
  const row = await db
    .prepare(
      `SELECT a.id,a.workspace_id AS workspaceId,a.project_id AS projectId,a.name,a.state,a.is_pinned AS isPinned,a.legal_hold AS legalHold,a.revision,a.created_at AS createdAt FROM albums a JOIN workspaces w ON w.id=a.workspace_id WHERE a.id=? AND w.owner_user_id=? AND a.state NOT IN ('deleting','deleted')`,
    )
    .bind(link.albumId, owner)
    .first<Record<string, unknown>>();
  if (!row) throw new WorkspaceFailure('NOT_FOUND', 404);
  const album = albumSchema.parse({
    ...row,
    linkId: link.albumLinkId,
    isPinned: Boolean(row.isPinned),
    legalHold: Boolean(row.legalHold),
  });
  return { ...link, album };
}

export async function guestContentLink(
  db: D1Database,
  secret: string | null,
  kind: ContentLinkKind,
  code: string,
) {
  const link = await resolveContentLink(db, kind, code);
  if (!link) throw new GuestAccessDenied();
  await new D1GuestAccessResolver(db).album(secret, link.albumId, 'can_view');
  return link;
}

/** A single indexed batch lookup for rows already authorized by the caller. */
export async function galleryContentLinks(
  db: D1Database,
  kind: ContentLinkKind,
  resourceIds: string[],
): Promise<Map<string, number>> {
  if (!resourceIds.length) return new Map();
  try {
    const ids = [...new Set(resourceIds)];
    const links = new Map<string, number>();
    for (let start = 0; start < ids.length; start += 80) {
      const batch = ids.slice(start, start + 80);
      const rows = await db
        .prepare(
          `SELECT resource_id,id FROM content_link_ids WHERE kind=? AND resource_id IN (${batch.map(() => '?').join(',')})`,
        )
        .bind(kind, ...batch)
        .all<{ resource_id: string; id: number }>();
      for (const row of rows.results) links.set(row.resource_id, row.id);
    }
    return links;
  } catch (error) {
    // Only old migration rehearsal fixtures lack this table. The production release gate requires 0077.
    if (
      error instanceof Error &&
      /no such table: content_link_ids/i.test(error.message)
    )
      return new Map();
    throw error;
  }
}

/** Enrich an authorized Album DTO without rewriting the immutable audit receipt. */
export async function withAlbumLink(
  db: D1Database,
  album: Album,
): Promise<Album> {
  const linkId = (await galleryContentLinks(db, 'album', [album.id])).get(
    album.id,
  );
  return linkId === undefined ? album : { ...album, linkId };
}
