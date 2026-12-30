-- Local proposal only: append-only owner authorization. No historical data changes.
CREATE TABLE processing_recovery_commands(
 job_id TEXT PRIMARY KEY REFERENCES image_processing_jobs(id),
 actor_id TEXT NOT NULL REFERENCES users(id),
 session_id TEXT NOT NULL,
 photo_id TEXT NOT NULL REFERENCES photos(id),
 version_id TEXT NOT NULL REFERENCES photo_versions(id),
 expected_epoch INTEGER NOT NULL CHECK(typeof(expected_epoch)='integer' AND expected_epoch BETWEEN 3 AND 9007199254740990),
 lease_token TEXT NOT NULL UNIQUE CHECK(length(lease_token)=36 AND lease_token GLOB '????????-????-????-????-????????????' AND lease_token NOT GLOB '*[^0-9A-Fa-f-]*' AND length(replace(lease_token,'-',''))=32),
 lease_until_ms INTEGER NOT NULL CHECK(typeof(lease_until_ms)='integer' AND lease_until_ms BETWEEN 1 AND 9007199254740991),
 created_at_ms INTEGER NOT NULL CHECK(typeof(created_at_ms)='integer' AND created_at_ms BETWEEN 1 AND 9007199254740991),
 CHECK(lease_until_ms>created_at_ms AND lease_until_ms<=created_at_ms+600000)
);
CREATE TRIGGER processing_recovery_no_update BEFORE UPDATE ON processing_recovery_commands BEGIN SELECT RAISE(ABORT,'IMMUTABLE_RECOVERY'); END;
CREATE TRIGGER processing_recovery_no_delete BEFORE DELETE ON processing_recovery_commands BEGIN SELECT RAISE(ABORT,'IMMUTABLE_RECOVERY'); END;
CREATE TRIGGER processing_recovery_insert_guard BEFORE INSERT ON processing_recovery_commands BEGIN
 SELECT CASE WHEN ABS(NEW.created_at_ms-unixepoch('subsec')*1000)>1000 OR NEW.lease_until_ms<=unixepoch('subsec')*1000 THEN RAISE(ABORT,'RECOVERY_CLOCK_INVALID') END;
 SELECT CASE WHEN NOT EXISTS(
  SELECT 1 FROM image_processing_jobs j JOIN photo_assets a ON a.id=j.id JOIN photo_versions v ON v.id=a.version_id
  JOIN photos p ON p.id=a.photo_id JOIN photo_version_heads h ON h.photo_id=p.id AND h.version_id=v.id
  JOIN albums al ON al.id=p.album_id AND al.workspace_id=p.workspace_id AND al.project_id=p.project_id
  JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id
  JOIN workspaces w ON w.id=p.workspace_id JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1
  JOIN owner_sessions s ON s.userId=o.user_id AND s.id=NEW.session_id AND s.expiresAt>unixepoch('subsec')*1000
  JOIN storage_nodes n ON n.id=a.storage_node_id AND n.status='active'
  WHERE j.id=NEW.job_id AND NEW.actor_id=o.user_id AND NEW.photo_id=p.id AND NEW.version_id=v.id
  AND j.recipe='browser-first-jpeg-82-v1' AND j.status='needs_review' AND j.reason_code='PROCESSING_IO_UNCERTAIN'
  AND j.lease_epoch=NEW.expected_epoch AND j.reserved_bytes=16777216 AND a.asset_kind='original' AND a.state='private'
  AND a.checksum_sha256=v.source_hash_sha256 AND a.byte_size=v.byte_size AND a.mime=v.mime
  AND a.storage_node_id='primary' AND n.provider='r2' AND n.bucket_name='PRIMARY_STORAGE' AND n.credential_ref='binding:PRIMARY_STORAGE' AND n.reserved_bytes>=16777216 AND EXISTS(SELECT 1 FROM workspace_storage_usage u WHERE u.workspace_id=p.workspace_id AND u.reserved_bytes>=16777216)
  AND al.state NOT IN('archived','deleting','deleted') AND pr.status NOT IN('archived','deleting','deleted')
  AND NOT EXISTS(SELECT 1 FROM photo_assets derived WHERE derived.photo_id=p.id AND derived.version_id=v.id AND derived.asset_kind IN('thumbnail','preview'))
  AND NOT EXISTS(SELECT 1 FROM owner_external_intents i WHERE i.job_id=j.id AND i.operation='processing.abandoned')
  AND NOT EXISTS(SELECT 1 FROM processing_review_commands r WHERE r.job_id=j.id)
  AND (SELECT COUNT(*) FROM image_processing_outputs out WHERE out.job_id=j.id AND out.kind IN('thumbnail','preview') AND out.object_key=p.workspace_id||'/'||p.project_id||'/'||p.album_id||'/'||j.id||'/derived/'||j.recipe||'/'||out.kind||'.jpg')=2
 ) THEN RAISE(ABORT,'RECOVERY_TARGET_UNAVAILABLE') END;
END;
CREATE TRIGGER processing_recovery_apply AFTER INSERT ON processing_recovery_commands BEGIN
 UPDATE image_processing_jobs SET status='running',lease_epoch=lease_epoch+1,attempts=attempts+1,lease_token=NEW.lease_token,lease_until_ms=NEW.lease_until_ms,reason_code=NULL,updated_at_ms=CAST(unixepoch('subsec')*1000 AS INTEGER),transition_id='processing-recovery-start:'||NEW.job_id||':'||NEW.expected_epoch
 WHERE id=NEW.job_id;
 INSERT INTO audit_events(event_id,actor_type,actor_id,session_id,workspace_id,project_id,album_id,photo_id,version_id,action,before_json,after_json,request_id)
 SELECT 'processing-recovery-authorization:'||NEW.job_id,'user',NEW.actor_id,NEW.session_id,p.workspace_id,p.project_id,p.album_id,p.id,NEW.version_id,'processing.recovery_requested',
 json_object('status','needs_review','leaseEpoch',NEW.expected_epoch,'reason','PROCESSING_IO_UNCERTAIN'),json_object('status','running','leaseEpoch',NEW.expected_epoch+1,'reservedBytes',16777216),'processing-recovery-start:'||NEW.job_id||':'||NEW.expected_epoch
 FROM photos p WHERE p.id=NEW.photo_id;
END;
-- Do not allow a fence-writer to start while recovery is active.
CREATE TRIGGER processing_recovery_abandon_guard BEFORE INSERT ON owner_external_intents
 WHEN NEW.operation='processing.abandoned' AND EXISTS(SELECT 1 FROM processing_recovery_commands c JOIN image_processing_jobs j ON j.id=c.job_id WHERE c.job_id=NEW.job_id AND j.status='running')
 BEGIN SELECT RAISE(ABORT,'RECOVERY_RUNNING'); END;
DROP TRIGGER processing_job_transition_guard;
CREATE TRIGGER processing_job_transition_guard BEFORE UPDATE ON image_processing_jobs BEGIN
  SELECT CASE WHEN NEW.id<>OLD.id OR NEW.recipe<>OLD.recipe OR NEW.created_at_ms<>OLD.created_at_ms OR NEW.transition_id=OLD.transition_id OR ABS(NEW.updated_at_ms-unixepoch('subsec')*1000)>60000 THEN RAISE(ABORT,'INVALID_PROCESSING_TRANSITION') END;
  SELECT CASE WHEN NOT (
    OLD.status='running' AND OLD.lease_until_ms<=unixepoch('subsec')*1000 AND NEW.status='needs_review' AND NEW.reason_code='PROCESSING_IO_UNCERTAIN' AND NEW.lease_epoch=OLD.lease_epoch AND NEW.reserved_bytes=OLD.reserved_bytes AND EXISTS(
      SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id AND rc.expected_epoch+1=OLD.lease_epoch AND OLD.lease_token=rc.lease_token AND NEW.transition_id='processing-recovery-expired:'||rc.job_id||':'||rc.expected_epoch
    )
  ) AND NOT EXISTS(
    SELECT 1 FROM photo_assets a JOIN photos p ON p.id=a.photo_id JOIN albums al ON al.id=p.album_id AND al.project_id=p.project_id AND al.workspace_id=p.workspace_id
    JOIN projects pr ON pr.id=p.project_id AND pr.workspace_id=p.workspace_id JOIN workspaces w ON w.id=p.workspace_id JOIN owners o ON o.user_id=w.owner_user_id AND o.enabled=1
    JOIN storage_nodes n ON n.id=a.storage_node_id AND n.status='active'
    WHERE a.id=NEW.id AND al.state NOT IN('archived','deleting','deleted') AND pr.status NOT IN('archived','deleting','deleted')
  ) THEN RAISE(ABORT,'PROCESSING_SOURCE_UNAVAILABLE') END;
  SELECT CASE WHEN NEW.status='succeeded' AND EXISTS(SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id) AND NOT EXISTS(
    SELECT 1 FROM processing_recovery_commands rc JOIN photo_assets a ON a.id=rc.job_id AND a.asset_kind='original' AND a.state='private' JOIN photo_version_heads h ON h.photo_id=rc.photo_id AND h.version_id=rc.version_id JOIN storage_nodes n ON n.id=a.storage_node_id AND n.id='primary' AND n.provider='r2' AND n.bucket_name='PRIMARY_STORAGE' AND n.credential_ref='binding:PRIMARY_STORAGE' AND n.status='active'
    WHERE rc.job_id=OLD.id AND a.photo_id=rc.photo_id AND a.version_id=rc.version_id AND rc.expected_epoch+1=OLD.lease_epoch AND rc.lease_token=OLD.lease_token
  ) THEN RAISE(ABORT,'RECOVERY_SCOPE_CHANGED') END;
  SELECT CASE WHEN NOT(
    (NEW.status='running' AND (OLD.status IN('queued','retryable') OR (OLD.status='running' AND OLD.lease_until_ms<=unixepoch('subsec')*1000)) AND NEW.lease_epoch=OLD.lease_epoch+1 AND NEW.lease_token IS NOT OLD.lease_token AND NEW.lease_until_ms<=unixepoch('subsec')*1000+600000 AND NEW.reason_code IS NULL AND NOT EXISTS(SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id))
    OR(OLD.status='needs_review' AND OLD.reason_code='PROCESSING_IO_UNCERTAIN' AND NEW.status='running' AND NEW.reason_code IS NULL AND NEW.lease_epoch=OLD.lease_epoch+1 AND NEW.reserved_bytes=OLD.reserved_bytes AND EXISTS(
      SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id AND rc.expected_epoch=OLD.lease_epoch AND NEW.lease_token=rc.lease_token AND NEW.lease_until_ms=rc.lease_until_ms AND NEW.transition_id='processing-recovery-start:'||rc.job_id||':'||rc.expected_epoch
    ))
    OR(OLD.status='running' AND OLD.lease_until_ms<=unixepoch('subsec')*1000 AND NEW.status='needs_review' AND NEW.reason_code='PROCESSING_IO_UNCERTAIN' AND NEW.lease_epoch=OLD.lease_epoch AND NEW.reserved_bytes=OLD.reserved_bytes AND EXISTS(
      SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id AND rc.expected_epoch+1=OLD.lease_epoch AND OLD.lease_token=rc.lease_token AND NEW.transition_id='processing-recovery-expired:'||rc.job_id||':'||rc.expected_epoch
    ))
    OR(OLD.status='needs_review' AND NEW.status='abandoned' AND NEW.lease_epoch=OLD.lease_epoch AND NEW.reason_code IS OLD.reason_code AND EXISTS(
      SELECT 1 FROM processing_review_commands c WHERE c.job_id=NEW.id AND c.request_id=NEW.transition_id AND c.expected_epoch=OLD.lease_epoch
    ))
    OR(OLD.status='running' AND OLD.lease_until_ms>unixepoch('subsec')*1000 AND NEW.status IN('retryable','needs_review','succeeded') AND (NEW.status<>'retryable' OR NOT EXISTS(SELECT 1 FROM processing_recovery_commands rc WHERE rc.job_id=OLD.id)) AND NEW.lease_epoch=OLD.lease_epoch AND NEW.reason_code IS CASE WHEN NEW.status='succeeded' THEN NULL WHEN NEW.status='retryable' OR (NEW.status='needs_review' AND NEW.recipe IN('cloudflare-images-jpeg-82-v1','browser-first-jpeg-82-v1') AND NEW.lease_epoch>=3 AND NEW.reason_code='PROCESSING_IO_UNCERTAIN') THEN 'PROCESSING_IO_UNCERTAIN' ELSE 'PROCESSING_CONTENT_INVALID' END)
  ) THEN RAISE(ABORT,'PROCESSING_LEASE_LOST') END;
  SELECT CASE WHEN NEW.status='running' AND (SELECT COUNT(*) FROM image_processing_outputs WHERE job_id=NEW.id)<>2 THEN RAISE(ABORT,'PROCESSING_OUTPUTS_MISSING') END;
  SELECT CASE WHEN NEW.reserved_bytes>OLD.reserved_bytes AND NOT EXISTS(
    SELECT 1 FROM photo_assets a JOIN workspace_storage_usage u ON u.workspace_id=a.workspace_id JOIN workspaces w ON w.id=u.workspace_id JOIN storage_nodes n ON n.id=a.storage_node_id
    WHERE a.id=NEW.id AND u.used_bytes+u.reserved_bytes+NEW.reserved_bytes-OLD.reserved_bytes<=w.quota_bytes AND n.used_bytes+n.reserved_bytes+NEW.reserved_bytes-OLD.reserved_bytes<=n.quota_bytes
  ) THEN RAISE(ABORT,'STORAGE_QUOTA_EXCEEDED') END;
END;
