-- Batch uploads: the browser puts up to 20 originals plus its own thumbnail/preview
-- straight into private R2, then one commit writes the finished photos in one transaction.
-- One batch row replaces the per-photo upload ledgers; per-photo processing and
-- matching rows are skipped while a commit is running (status 'committing' only ever
-- exists inside that single D1 transaction). The existing per-photo path is unchanged.
-- Recovery: stop calling the batch routes; reserved batches expire through cron and
-- release their reservation. Repair forward; never drop committed photos.

PRAGMA defer_foreign_keys=ON;

CREATE TABLE upload_batches(
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES users(id),
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  project_id TEXT NOT NULL,
  album_id TEXT NOT NULL,
  storage_node_id TEXT NOT NULL REFERENCES storage_nodes(id),
  items_json TEXT NOT NULL CHECK(json_valid(items_json) AND json_type(items_json)='array'),
  photo_count INTEGER NOT NULL CHECK(photo_count BETWEEN 1 AND 20 AND photo_count=json_array_length(items_json)),
  reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>0),
  status TEXT NOT NULL CHECK(status IN('reserved','committing','committed','expired')),
  committed_count INTEGER NOT NULL DEFAULT 0 CHECK(committed_count BETWEEN 0 AND photo_count),
  committed_bytes INTEGER NOT NULL DEFAULT 0 CHECK(committed_bytes BETWEEN 0 AND reserved_bytes),
  finished_session_id TEXT,
  created_at_ms INTEGER NOT NULL,
  expires_at_ms INTEGER NOT NULL CHECK(expires_at_ms>created_at_ms),
  finished_at_ms INTEGER,
  FOREIGN KEY(album_id,project_id,workspace_id) REFERENCES albums(id,project_id,workspace_id)
);
CREATE INDEX upload_batches_open ON upload_batches(expires_at_ms) WHERE status='reserved';
CREATE INDEX upload_batches_committing ON upload_batches(status) WHERE status='committing';

CREATE TRIGGER upload_batch_insert_guard BEFORE INSERT ON upload_batches BEGIN
  SELECT CASE WHEN NEW.status<>'reserved' OR NEW.committed_count<>0 OR NEW.committed_bytes<>0
    OR NEW.finished_session_id IS NOT NULL OR NEW.finished_at_ms IS NOT NULL
    OR ABS(NEW.created_at_ms-unixepoch('subsec')*1000)>60000 OR NEW.expires_at_ms>NEW.created_at_ms+3600000
    THEN RAISE(ABORT,'INVALID_INPUT') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM owners o JOIN owner_sessions s ON s.userId=o.user_id
    WHERE o.user_id=NEW.actor_id AND o.enabled=1 AND s.id=NEW.session_id AND s.expiresAt>unixepoch('subsec')*1000)
    THEN RAISE(ABORT,'OWNER_REQUIRED') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workspaces w
    JOIN projects p ON p.workspace_id=w.id AND p.id=NEW.project_id AND p.status NOT IN('archived','deleting','deleted')
    JOIN albums a ON a.id=NEW.album_id AND a.project_id=p.id AND a.workspace_id=w.id AND a.state NOT IN('archived','deleting','deleted')
    WHERE w.id=NEW.workspace_id AND w.owner_user_id=NEW.actor_id AND w.deleted_at_ms IS NULL)
    THEN RAISE(ABORT,'NOT_FOUND') END;
  SELECT CASE WHEN COALESCE((SELECT recipe FROM workspace_image_processing_policies WHERE workspace_id=NEW.workspace_id),'')<>'browser-first-jpeg-82-v1'
    OR NOT EXISTS(SELECT 1 FROM storage_nodes n WHERE n.id=NEW.storage_node_id AND n.status='active')
    THEN RAISE(ABORT,'BATCH_UPLOAD_UNAVAILABLE') END;
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM workspace_storage_usage u JOIN workspaces w ON w.id=u.workspace_id
    JOIN storage_nodes n ON n.id=NEW.storage_node_id
    WHERE u.workspace_id=NEW.workspace_id AND u.used_bytes+u.reserved_bytes+NEW.reserved_bytes<=w.quota_bytes
      AND n.used_bytes+n.reserved_bytes+NEW.reserved_bytes<=n.quota_bytes)
    THEN RAISE(ABORT,'STORAGE_QUOTA_EXCEEDED') END;
END;

CREATE TRIGGER upload_batch_reserve AFTER INSERT ON upload_batches BEGIN
  UPDATE workspace_storage_usage SET reserved_bytes=reserved_bytes+NEW.reserved_bytes WHERE workspace_id=NEW.workspace_id;
  UPDATE storage_nodes SET reserved_bytes=reserved_bytes+NEW.reserved_bytes WHERE id=NEW.storage_node_id;
END;

CREATE TRIGGER upload_batch_transition_guard BEFORE UPDATE ON upload_batches BEGIN
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.actor_id<>OLD.actor_id OR NEW.session_id<>OLD.session_id
    OR NEW.workspace_id<>OLD.workspace_id OR NEW.project_id<>OLD.project_id OR NEW.album_id<>OLD.album_id
    OR NEW.storage_node_id<>OLD.storage_node_id OR NEW.items_json<>OLD.items_json OR NEW.photo_count<>OLD.photo_count
    OR NEW.reserved_bytes<>OLD.reserved_bytes OR NEW.created_at_ms<>OLD.created_at_ms OR NEW.expires_at_ms<>OLD.expires_at_ms
    THEN RAISE(ABORT,'IMMUTABLE_UPLOAD_BATCH') END;
  SELECT CASE WHEN NOT(
    (OLD.status='reserved' AND NEW.status='committing' AND NEW.committed_count=0 AND NEW.committed_bytes=0)
    OR (OLD.status='committing' AND NEW.status='committed' AND NEW.committed_count>0 AND NEW.finished_at_ms IS NOT NULL)
    OR (OLD.status='reserved' AND NEW.status='expired' AND NEW.committed_count=0 AND NEW.committed_bytes=0 AND NEW.finished_at_ms IS NOT NULL)
  ) THEN RAISE(ABORT,'INVALID_STATE_TRANSITION') END;
  SELECT CASE WHEN NEW.finished_session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM owners o JOIN owner_sessions s ON s.userId=o.user_id
    WHERE o.user_id=OLD.actor_id AND o.enabled=1 AND s.id=NEW.finished_session_id AND s.expiresAt>unixepoch('subsec')*1000)
    THEN RAISE(ABORT,'OWNER_REQUIRED') END;
END;

CREATE TRIGGER upload_batch_finish AFTER UPDATE OF status ON upload_batches WHEN NEW.status IN('committed','expired') BEGIN
  UPDATE workspace_storage_usage SET reserved_bytes=reserved_bytes-NEW.reserved_bytes,used_bytes=used_bytes+NEW.committed_bytes WHERE workspace_id=NEW.workspace_id;
  UPDATE storage_nodes SET reserved_bytes=reserved_bytes-NEW.reserved_bytes,used_bytes=used_bytes+NEW.committed_bytes WHERE id=NEW.storage_node_id;
  INSERT INTO audit_events(event_id,actor_type,actor_id,session_id,workspace_id,project_id,album_id,action,after_json,request_id)
    VALUES('upload-batch:'||NEW.id,CASE WHEN NEW.finished_session_id IS NULL THEN 'system' ELSE 'user' END,
      CASE WHEN NEW.finished_session_id IS NULL THEN NULL ELSE NEW.actor_id END,NEW.finished_session_id,
      NEW.workspace_id,NEW.project_id,NEW.album_id,'upload.batch_'||NEW.status,
      json_object('batchId',NEW.id,'photos',NEW.committed_count,'bytes',NEW.committed_bytes,'reservedBytes',NEW.reserved_bytes),
      'upload-batch:'||NEW.id);
END;

CREATE TRIGGER upload_batches_no_delete BEFORE DELETE ON upload_batches BEGIN SELECT RAISE(ABORT,'IMMUTABLE_UPLOAD_BATCH'); END;

-- While a commit runs, every inserted row must belong to that batch.
CREATE TRIGGER upload_batch_photo_guard BEFORE INSERT ON photos
WHEN EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM upload_batches b
    JOIN albums a ON a.id=b.album_id AND a.state NOT IN('archived','deleting','deleted')
    JOIN projects p ON p.id=b.project_id AND p.status NOT IN('archived','deleting','deleted')
    WHERE b.status='committing' AND b.workspace_id=NEW.workspace_id AND b.project_id=NEW.project_id AND b.album_id=NEW.album_id
      AND EXISTS(SELECT 1 FROM json_each(b.items_json) e WHERE json_extract(e.value,'$.photoId')=NEW.id))
    THEN RAISE(ABORT,'BATCH_SCOPE_MISMATCH') END;
END;

CREATE TRIGGER upload_batch_job_guard BEFORE INSERT ON image_processing_jobs
WHEN EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  SELECT CASE WHEN NEW.status<>'succeeded' OR NEW.recipe<>'browser-first-jpeg-82-v1' OR NEW.reserved_bytes<>0
    OR NEW.lease_epoch<>1 OR NEW.attempts<>1 OR NOT json_valid(NEW.result_json)
    OR json_type(NEW.result_json)<>'array' OR json_array_length(NEW.result_json)<>2
    OR NOT EXISTS(SELECT 1 FROM photo_assets a JOIN photo_versions v ON v.id=a.version_id
      WHERE a.id=NEW.id AND a.asset_kind='original' AND a.state='private' AND a.checksum_sha256=v.source_hash_sha256
        AND a.byte_size=v.byte_size AND a.mime=v.mime)
    THEN RAISE(ABORT,'BATCH_SCOPE_MISMATCH') END;
END;

CREATE TRIGGER upload_batch_output_guard BEFORE INSERT ON image_processing_outputs
WHEN EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM image_processing_jobs j JOIN photo_assets a ON a.id=j.id JOIN photos p ON p.id=a.photo_id
    WHERE j.id=NEW.job_id AND j.status='succeeded' AND NEW.object_key=p.workspace_id||'/'||p.project_id||'/'||p.album_id||'/'||j.id||'/derived/'||j.recipe||'/'||NEW.kind||'.jpg'
  ) THEN RAISE(ABORT,'BATCH_SCOPE_MISMATCH') END;
END;

DROP TRIGGER processing_original_outbox;
CREATE TRIGGER processing_original_outbox AFTER INSERT ON photo_assets WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') AND ( NEW.asset_kind='original') BEGIN
  INSERT INTO image_processing_jobs(id,recipe,status,transition_id,created_at_ms,updated_at_ms)
    SELECT NEW.id,COALESCE((SELECT recipe FROM workspace_image_processing_policies WHERE workspace_id=NEW.workspace_id),'local-sharp-0.35.5-v1'),CASE WHEN v.width IS NOT NULL AND v.height IS NOT NULL AND v.byte_size<=CASE WHEN COALESCE((SELECT recipe FROM workspace_image_processing_policies WHERE workspace_id=NEW.workspace_id),'local-sharp-0.35.5-v1') IN('cloudflare-images-jpeg-82-v1','browser-first-jpeg-82-v1') THEN 16777216 ELSE 67108864 END THEN 'queued' ELSE 'unsupported' END,
      NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER),CAST(unixepoch('subsec')*1000 AS INTEGER) FROM photo_versions v WHERE v.id=NEW.version_id;
END;

DROP TRIGGER processing_job_insert_guard;
CREATE TRIGGER processing_job_insert_guard BEFORE INSERT ON image_processing_jobs WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
 SELECT CASE WHEN NEW.recipe<>COALESCE((SELECT p.recipe FROM workspace_image_processing_policies p JOIN photo_assets a ON a.workspace_id=p.workspace_id WHERE a.id=NEW.id),'local-sharp-0.35.5-v1') THEN RAISE(ABORT,'PROCESSING_RECIPE_MISMATCH') END;
 SELECT CASE WHEN NEW.status='queued' AND NEW.recipe IN('cloudflare-images-jpeg-82-v1','browser-first-jpeg-82-v1') AND EXISTS(SELECT 1 FROM photo_assets WHERE id=NEW.id AND byte_size>16777216) THEN RAISE(ABORT,'PROCESSING_SOURCE_LIMIT') END;
  SELECT CASE WHEN NEW.status NOT IN('queued','unsupported') OR NEW.reserved_bytes<>0 OR NEW.lease_epoch<>0 OR NOT EXISTS(
    SELECT 1 FROM photo_assets a JOIN photo_versions v ON v.id=a.version_id WHERE a.id=NEW.id AND a.asset_kind='original' AND a.state='private' AND a.checksum_sha256=v.source_hash_sha256 AND a.byte_size=v.byte_size AND a.mime=v.mime
  ) THEN RAISE(ABORT,'PROCESSING_SOURCE_INVALID') END;
END;

DROP TRIGGER processing_job_slots;
CREATE TRIGGER processing_job_slots AFTER INSERT ON image_processing_jobs WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  INSERT INTO image_processing_outputs(job_id,kind,asset_id,object_key,max_bytes)
    SELECT NEW.id,k.kind,lower(hex(randomblob(4)))||'-'||lower(hex(randomblob(2)))||'-4'||substr(lower(hex(randomblob(2))),2)||'-8'||substr(lower(hex(randomblob(2))),2)||'-'||lower(hex(randomblob(6))),
      p.workspace_id||'/'||p.project_id||'/'||p.album_id||'/'||NEW.id||'/derived/'||NEW.recipe||'/'||k.kind||'.jpg',8388608
    FROM photo_assets a JOIN photos p ON p.id=a.photo_id CROSS JOIN(SELECT 'thumbnail' AS kind UNION ALL SELECT 'preview') k WHERE a.id=NEW.id;
  INSERT INTO audit_events(event_id,actor_type,workspace_id,project_id,album_id,photo_id,version_id,action,after_json,request_id)
    SELECT 'processing:'||NEW.id||':0:'||NEW.status,'system',p.workspace_id,p.project_id,p.album_id,p.id,a.version_id,'processing.enqueued',json_object('jobId',NEW.id,'status',NEW.status,'recipe',NEW.recipe),NEW.transition_id
    FROM photo_assets a JOIN photos p ON p.id=a.photo_id WHERE a.id=NEW.id;
END;

DROP TRIGGER processing_output_insert_guard;
CREATE TRIGGER processing_output_insert_guard BEFORE INSERT ON image_processing_outputs WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM image_processing_jobs j JOIN photo_assets a ON a.id=j.id JOIN photos p ON p.id=a.photo_id
    WHERE j.id=NEW.job_id AND j.status IN('queued','unsupported') AND NEW.object_key=p.workspace_id||'/'||p.project_id||'/'||p.album_id||'/'||j.id||'/derived/'||j.recipe||'/'||NEW.kind||'.jpg'
  ) THEN RAISE(ABORT,'PROCESSING_OUTPUT_SCOPE_MISMATCH') END;
END;

DROP TRIGGER album_matching_changes_photo_insert;
CREATE TRIGGER album_matching_changes_photo_insert
AFTER INSERT ON photos WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  INSERT INTO album_matching_changes(
    workspace_id,project_id,album_id,kind,source_id,source_revision,source_state
  ) VALUES(NEW.workspace_id,NEW.project_id,NEW.album_id,'photo',NEW.id,0,'');
END;

DROP TRIGGER album_matching_changes_version_insert;
CREATE TRIGGER album_matching_changes_version_insert
AFTER INSERT ON photo_versions WHEN NOT EXISTS(SELECT 1 FROM upload_batches WHERE status='committing') BEGIN
  SELECT CASE WHEN NOT EXISTS(
      SELECT 1 FROM photos p
      WHERE p.id=NEW.photo_id AND p.workspace_id=NEW.workspace_id)
    THEN RAISE(ABORT,'ALBUM_MATCHING_CHANGE_SOURCE_MISMATCH') END;
  INSERT INTO album_matching_changes(
    workspace_id,project_id,album_id,kind,source_id,source_revision,source_state
  )
  SELECT p.workspace_id,p.project_id,p.album_id,'version',NEW.id,0,''
  FROM photos p
  WHERE p.id=NEW.photo_id AND p.workspace_id=NEW.workspace_id;
END;
