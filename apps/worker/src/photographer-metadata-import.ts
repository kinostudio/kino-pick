import { z } from 'zod';
import { extractPhotographerContainerMetadata } from '../../../packages/image-processing/src/photographer-container';
import { D1PhotographerRecommendationsRepository } from './photographer-recommendations';
import {
  photographerRecommendationsCapability,
  type WorkerEnv,
} from './config';
import { WorkspaceFailure } from './workspaces';
import { storageBucketForNode } from './private-storage';
import {
  stagingCollaborationValidationEnabled,
  stagingGuestAlbumScopeAllowed,
  stagingGuestValidationEnabled,
} from './staging-guest-scope';

const sourceSchema = z.object({
  assetId: z.uuid(),
  workspaceId: z.uuid(),
  projectId: z.uuid(),
  albumId: z.uuid(),
  photoId: z.uuid(),
  versionId: z.uuid(),
  objectKey: z.string().min(1),
  storageNodeId: z.string().min(1).max(128),
  size: z
    .number()
    .int()
    .positive()
    .max(64 * 1024 * 1024),
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

/** Reads server-owned immutable original evidence; no metadata or object key comes from a client. */
export async function importPhotographerOriginal(
  env: WorkerEnv,
  actorId: string,
  sessionId: string,
  photoId: string,
  input: { requestId: string; expectedRevision: number; versionId: string },
) {
  const repo = new D1PhotographerRecommendationsRepository(
    env.DB,
    actorId,
    sessionId,
    photographerRecommendationsCapability(env),
  );
  await repo.readPhoto(photoId, input.versionId);
  const row = await env.DB.prepare(
    `SELECT a.id AS assetId,p.workspace_id AS workspaceId,
    p.project_id AS projectId,p.album_id AS albumId,p.id AS photoId,v.id AS versionId,
    a.object_key AS objectKey,a.storage_node_id AS storageNodeId,
    a.byte_size AS size,a.mime,a.checksum_sha256 AS sourceSha256
    FROM photos p JOIN photo_versions v ON v.photo_id=p.id AND v.workspace_id=p.workspace_id
    JOIN photo_assets a ON a.version_id=v.id AND a.photo_id=p.id AND a.workspace_id=p.workspace_id
      AND a.asset_kind='original' AND a.state='private'
    JOIN workspaces w ON w.id=p.workspace_id AND w.owner_user_id=?
    JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1
    JOIN owner_sessions s ON s.userId=o.user_id AND s.id=? AND s.expiresAt>unixepoch('subsec')*1000
    JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id
    JOIN albums al ON al.id=p.album_id AND al.project_id=pr.id AND al.workspace_id=p.workspace_id
    WHERE p.id=? AND v.id=? AND pr.status NOT IN('archived','deleting','deleted')
    AND al.state NOT IN('archived','deleting','deleted')`,
  )
    .bind(
      actorId,
      sessionId,
      z.uuid().parse(photoId),
      z.uuid().parse(input.versionId),
    )
    .first();
  if (!row) throw new WorkspaceFailure('NOT_FOUND', 404);
  return importFromSource(env, actorId, repo, sourceSchema.parse(row), input);
}

async function importFromSource(
  env: WorkerEnv,
  actorId: string,
  repo: D1PhotographerRecommendationsRepository,
  source: z.infer<typeof sourceSchema>,
  input: { requestId: string; expectedRevision: number },
  serverRequest = false,
) {
  if (
    stagingGuestValidationEnabled(env) &&
    !(await stagingGuestAlbumScopeAllowed(
      env.DB,
      actorId,
      source.projectId,
      source.albumId,
      stagingCollaborationValidationEnabled(env),
      false,
    ))
  )
    throw new WorkspaceFailure('NOT_FOUND', 404);
  const storage = storageBucketForNode(env, source.storageNodeId);
  const head = await storage.head(source.objectKey);
  const checksum = head?.checksums.sha256
    ? Array.from(new Uint8Array(head.checksums.sha256), (value) =>
        value.toString(16).padStart(2, '0'),
      ).join('')
    : null;
  if (
    !head ||
    head.size !== source.size ||
    checksum !== source.sourceSha256 ||
    head.httpMetadata?.contentType !== source.mime
  )
    throw new WorkspaceFailure('ASSET_UNAVAILABLE', 503);
  // Container parsers read adjacent marker headers a few bytes at a time.
  let windowStart = 0;
  let windowBytes = new Uint8Array(0);
  const metadata = await extractPhotographerContainerMetadata(
    {
      size: source.size,
      read: async (offset, length) => {
        if (
          offset >= windowStart &&
          offset + length <= windowStart + windowBytes.length
        )
          return windowBytes.subarray(
            offset - windowStart,
            offset - windowStart + length,
          );
        const readLength = Math.min(
          source.size - offset,
          Math.max(length, 16 * 1024),
        );
        const object = await storage.get(source.objectKey, {
          range: { offset, length: readLength },
          onlyIf: { etagMatches: head.etag },
        });
        if (!object || !('body' in object) || object.etag !== head.etag)
          throw new WorkspaceFailure('ASSET_UNAVAILABLE', 503);
        const bytes = new Uint8Array(await object.arrayBuffer());
        if (bytes.length !== readLength)
          throw new WorkspaceFailure('ASSET_UNAVAILABLE', 503);
        windowStart = offset;
        windowBytes = bytes;
        return bytes.subarray(0, length);
      },
    },
    source.mime,
  );
  return repo.importFromVerifiedSource(
    {
      requestId: input.requestId,
      expectedRevision: input.expectedRevision,
      workspaceId: source.workspaceId,
      projectId: source.projectId,
      albumId: source.albumId,
      photoId: source.photoId,
      versionId: source.versionId,
      assetId: source.assetId,
      sourceSha256: source.sourceSha256,
      sourceMime: source.mime,
      metadata,
    },
    { serverRequest },
  );
}

/** Completion wake-up only; retries never overwrite manual values or create repeated imports. */
export async function importCompletedUploadMetadata(
  env: WorkerEnv,
  actorId: string,
  sessionId: string,
  uploadId: string,
) {
  if (!photographerRecommendationsCapability(env)) return;
  const repo = new D1PhotographerRecommendationsRepository(
    env.DB,
    actorId,
    sessionId,
    true,
  );
  if (!(await repo.capability())) return;
  // One read: the completed original, its live owner/album scope, and whether
  // this version already has imported metadata.
  const row = await env.DB.prepare(
    `SELECT a.id AS assetId,p.workspace_id AS workspaceId,
    p.project_id AS projectId,p.album_id AS albumId,p.id AS photoId,v.id AS versionId,
    a.object_key AS objectKey,a.storage_node_id AS storageNodeId,
    a.byte_size AS size,a.mime,a.checksum_sha256 AS sourceSha256,
    m.revision AS revision,m.source_asset_id AS importedAssetId
    FROM upload_sessions u
    JOIN photo_assets a ON a.object_key=u.object_key AND a.workspace_id=u.workspace_id
      AND a.asset_kind='original' AND a.state='private'
    JOIN photos p ON p.id=a.photo_id AND p.workspace_id=a.workspace_id
    JOIN photo_versions v ON v.id=a.version_id AND v.photo_id=p.id AND v.workspace_id=p.workspace_id
    JOIN photo_version_heads h ON h.photo_id=p.id AND h.workspace_id=p.workspace_id
    JOIN workspaces w ON w.id=p.workspace_id AND w.owner_user_id=u.actor_id
    JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1
    JOIN owner_sessions s ON s.userId=o.user_id AND s.id=? AND s.expiresAt>unixepoch('subsec')*1000
    JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id
    JOIN albums al ON al.id=p.album_id AND al.project_id=pr.id AND al.workspace_id=p.workspace_id
    LEFT JOIN photographer_photo_metadata m ON m.photo_id=p.id AND m.version_id=v.id
    WHERE u.id=? AND u.actor_id=?
    AND pr.status NOT IN('archived','deleting','deleted')
    AND al.state NOT IN('archived','deleting','deleted')
    AND (EXISTS(SELECT 1 FROM upload_completions c WHERE c.upload_session_id=u.id
      AND c.actor_id=u.actor_id AND c.photo_id=a.photo_id AND c.version_id=a.version_id AND c.asset_id=a.id)
      OR EXISTS(SELECT 1 FROM upload_version_completions c WHERE c.upload_session_id=u.id
      AND c.actor_id=u.actor_id AND c.photo_id=a.photo_id AND c.version_id=a.version_id AND c.asset_id=a.id))`,
  )
    .bind(sessionId, uploadId, actorId)
    .first<{ revision: number | null; importedAssetId: string | null }>();
  if (!row || row.importedAssetId !== null) return;
  await importFromSource(
    env,
    actorId,
    repo,
    sourceSchema.parse(row),
    { requestId: crypto.randomUUID(), expectedRevision: row.revision ?? 0 },
    true,
  );
}
