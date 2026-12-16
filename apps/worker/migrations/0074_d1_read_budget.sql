-- Keep per-upload D1 reads independent of how many photos the Owner already has.
-- Additive only: two indexes, one side table kept in step by triggers, one view
-- rewritten to the same rows. Recovery: drop the new objects and recreate the
-- 0072 view; no existing row is changed.

-- upload_session_add_spec, the completion dimension guard and the completion
-- path look up the reservation by upload session; without this each lookup
-- scanned every upload request of the Owner.
CREATE INDEX upload_requests_by_session
 ON upload_requests(upload_session_id,operation);

-- Request-ID namespace guards compare lower(request_id) on audit_events.
-- lower() leads so exact-request_id lookups keep their narrower indexes.
CREATE INDEX audit_events_user_request_ci
 ON audit_events(lower(request_id),actor_id) WHERE actor_type='user';

-- Completed uploads keep status='reserved' forever (their rows are frozen), so
-- "reserved and not completed" had to visit every upload ever made. This table
-- holds only the sessions that can still hold capacity.
CREATE TABLE upload_open_reservations(
 upload_session_id TEXT PRIMARY KEY REFERENCES upload_sessions(id)
);
INSERT INTO upload_open_reservations(upload_session_id)
 SELECT u.id FROM upload_sessions u
 WHERE u.status='reserved'
   AND NOT EXISTS(SELECT 1 FROM upload_completions c WHERE c.upload_session_id=u.id)
   AND NOT EXISTS(SELECT 1 FROM upload_version_completions c WHERE c.upload_session_id=u.id);
CREATE TRIGGER upload_open_reservation_insert AFTER INSERT ON upload_sessions
WHEN NEW.status='reserved' BEGIN
 INSERT INTO upload_open_reservations(upload_session_id) VALUES(NEW.id);
END;
CREATE TRIGGER upload_open_reservation_status AFTER UPDATE OF status ON upload_sessions
WHEN NEW.status<>'reserved' BEGIN
 DELETE FROM upload_open_reservations WHERE upload_session_id=NEW.id;
END;
CREATE TRIGGER upload_open_reservation_completed AFTER INSERT ON upload_completions BEGIN
 DELETE FROM upload_open_reservations WHERE upload_session_id=NEW.upload_session_id;
END;
CREATE TRIGGER upload_open_reservation_version_completed AFTER INSERT ON upload_version_completions BEGIN
 DELETE FROM upload_open_reservations WHERE upload_session_id=NEW.upload_session_id;
END;

-- Same rows as before: the original predicates stay, the side table only
-- narrows which sessions are visited.
DROP VIEW storage_pending_derivative_capacity;
CREATE VIEW storage_pending_derivative_capacity AS
SELECT storage_node_id,workspace_id,SUM(pending_bytes) AS pending_bytes
FROM (
 SELECT u.storage_node_id,u.workspace_id,16777216 AS pending_bytes
 FROM upload_open_reservations o JOIN upload_sessions u ON u.id=o.upload_session_id
 WHERE u.status='reserved'
   AND NOT EXISTS(SELECT 1 FROM upload_completions c WHERE c.upload_session_id=u.id)
   AND NOT EXISTS(SELECT 1 FROM upload_version_completions c WHERE c.upload_session_id=u.id)
 UNION ALL
 SELECT a.storage_node_id,a.workspace_id,16777216-j.reserved_bytes AS pending_bytes
 FROM image_processing_jobs j JOIN photo_assets a ON a.id=j.id
 WHERE j.status IN('queued','running','retryable','needs_review')
   AND j.reserved_bytes<16777216
) pending
GROUP BY storage_node_id,workspace_id;
