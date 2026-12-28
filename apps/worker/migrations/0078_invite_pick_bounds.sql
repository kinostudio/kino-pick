-- Explicit single-album share ranges live in the existing immutable creation command.
-- Without a range (all existing links), the live album/project policy still applies.
CREATE VIEW invite_pick_bounds AS
SELECT ia.invite_id, ia.album_id,
  COALESCE(json_extract(c.payload_json,'$.pickRange.minimum'), p.minimum) AS minimum,
  COALESCE(json_extract(c.payload_json,'$.pickRange.maximum'), p.maximum) AS maximum
FROM guest_invite_albums ia
JOIN effective_selection_policy p ON p.album_id=ia.album_id AND p.workspace_id=ia.workspace_id AND p.project_id=ia.project_id
LEFT JOIN invite_creation_commands c ON c.invite_id=ia.invite_id;

CREATE TRIGGER invite_pick_range_guard BEFORE INSERT ON invite_creation_commands
WHEN json_type(NEW.payload_json,'$.pickRange') IS NOT NULL BEGIN
  SELECT CASE WHEN json_type(NEW.payload_json,'$.pickRange') IS NOT 'object'
    OR json_array_length(NEW.payload_json,'$.albumIds') IS NOT 1
    OR json_type(NEW.payload_json,'$.pickRange.minimum') IS NOT 'integer'
    OR json_type(NEW.payload_json,'$.pickRange.maximum') IS NOT 'integer'
    OR NOT (
      (json_extract(NEW.payload_json,'$.pickRange.minimum')=0 AND json_extract(NEW.payload_json,'$.pickRange.maximum')=0
       AND (json_extract(NEW.payload_json,'$.permissionsMask') & 520)=0)
      OR (json_extract(NEW.payload_json,'$.pickRange.minimum') BETWEEN 1 AND json_extract(NEW.payload_json,'$.pickRange.maximum')
       AND json_extract(NEW.payload_json,'$.pickRange.maximum')<=100000
       AND (json_extract(NEW.payload_json,'$.permissionsMask') & 520)=520)
    ) THEN RAISE(ABORT,'INVALID_INVITE_SCOPE') END;
END;

DROP TRIGGER guest_selection_state_limit_guard;
CREATE TRIGGER guest_selection_state_limit_guard
BEFORE INSERT ON guest_selection_state
WHEN NOT EXISTS(
  SELECT 1 FROM guest_selection_state s
  WHERE s.invite_id=NEW.invite_id AND s.guest_id=NEW.guest_id
    AND s.album_id=NEW.album_id AND s.photo_id=NEW.photo_id
) BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM invite_pick_bounds p
    WHERE p.album_id=NEW.album_id AND p.invite_id=NEW.invite_id AND p.maximum IS NOT NULL
      AND (SELECT count(*) FROM guest_selection_state s
        WHERE s.invite_id=NEW.invite_id AND s.guest_id=NEW.guest_id
          AND s.album_id=NEW.album_id)>=p.maximum
  ) THEN RAISE(ABORT,'SELECTION_LIMIT_REACHED') END;
END;

DROP TRIGGER guest_selection_submission_bounds_guard;
CREATE TRIGGER guest_selection_submission_bounds_guard
AFTER INSERT ON guest_selection_submissions BEGIN
  SELECT CASE WHEN (
    SELECT count(*) FROM guest_selection_state s
    WHERE s.invite_id=NEW.invite_id AND s.guest_id=NEW.guest_id AND s.album_id=NEW.album_id
  )<COALESCE((SELECT p.minimum FROM invite_pick_bounds p WHERE p.album_id=NEW.album_id AND p.invite_id=NEW.invite_id),1)
    THEN RAISE(ABORT,'SELECTION_MINIMUM_NOT_MET') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM invite_pick_bounds p
    WHERE p.album_id=NEW.album_id AND p.invite_id=NEW.invite_id AND p.maximum IS NOT NULL
      AND (SELECT count(*) FROM guest_selection_state s
        WHERE s.invite_id=NEW.invite_id AND s.guest_id=NEW.guest_id AND s.album_id=NEW.album_id)>p.maximum
  ) THEN RAISE(ABORT,'SELECTION_LIMIT_REACHED') END;
END;

-- Keep the existing 0072 ownership, immutability, replay, revision and timestamp
-- guards. Only inherited rounds constrain later owner default-policy updates.
DROP TRIGGER selection_policy_configuration_command_guard;
CREATE TRIGGER selection_policy_configuration_command_guard
BEFORE INSERT ON selection_policy_configuration_commands BEGIN
  SELECT CASE WHEN NOT EXISTS(
    SELECT 1 FROM owners o JOIN owner_sessions s ON s.userId=o.user_id
      AND s.id=NEW.session_id AND s.expiresAt>unixepoch('subsec')*1000
    WHERE o.user_id=NEW.actor_id AND o.enabled=1
  ) THEN RAISE(ABORT,'OWNER_REQUIRED') END;
  SELECT CASE WHEN NEW.target_type='project' AND NOT EXISTS(
    SELECT 1 FROM projects p JOIN workspaces w ON w.id=p.workspace_id
    WHERE p.id=NEW.project_id AND p.workspace_id=NEW.workspace_id
      AND w.owner_user_id=NEW.actor_id
  ) THEN RAISE(ABORT,'NOT_FOUND') END;
  SELECT CASE WHEN NEW.target_type='album' AND NOT EXISTS(
    SELECT 1 FROM albums a JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
      JOIN workspaces w ON w.id=a.workspace_id
    WHERE a.id=NEW.album_id AND a.workspace_id=NEW.workspace_id
      AND a.project_id=NEW.project_id AND w.owner_user_id=NEW.actor_id
  ) THEN RAISE(ABORT,'NOT_FOUND') END;
  SELECT CASE WHEN (NEW.target_type='project' AND NOT EXISTS(
      SELECT 1 FROM projects p WHERE p.id=NEW.project_id AND p.workspace_id=NEW.workspace_id
        AND p.status NOT IN('archived','deleting','deleted')
    )) OR (NEW.target_type='album' AND NOT EXISTS(
      SELECT 1 FROM albums a JOIN projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
      WHERE a.id=NEW.album_id AND a.workspace_id=NEW.workspace_id
        AND a.project_id=NEW.project_id AND a.state IN('active','draft')
        AND p.status NOT IN('archived','deleting','deleted')
    )) THEN RAISE(ABORT,'RESOURCE_NOT_EDITABLE') END;

  SELECT CASE WHEN EXISTS(SELECT 1 FROM request_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM upload_requests c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM upload_workflow_requests c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM processing_review_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM invite_revocation_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM invite_creation_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM selection_policy_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM audit_events e WHERE e.actor_type='user' AND e.actor_id=NEW.actor_id
      AND e.action='selection.reopened' AND e.request_id=NEW.request_id)
    OR EXISTS(SELECT 1 FROM shared_review_owner_commands c WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id)
    THEN RAISE(ABORT,'REQUEST_ID_CONFLICT') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM selection_policy_configuration_commands c
    WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id
      AND (c.target_type<>NEW.target_type OR c.workspace_id<>NEW.workspace_id
        OR c.project_id<>NEW.project_id OR c.album_id IS NOT NEW.album_id
        OR c.expected_project_revision<>NEW.expected_project_revision
        OR c.expected_album_revision IS NOT NEW.expected_album_revision
        OR c.configuration IS NOT NEW.configuration OR c.minimum IS NOT NEW.minimum
        OR c.maximum IS NOT NEW.maximum OR c.payload_json<>NEW.payload_json
        OR c.legacy_payload_json IS NOT NEW.legacy_payload_json)
  ) THEN RAISE(ABORT,'REQUEST_ID_CONFLICT') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM selection_policy_configuration_commands c
    WHERE c.actor_id=NEW.actor_id AND c.request_id=NEW.request_id
  ) THEN RAISE(IGNORE) END;

  SELECT CASE WHEN NEW.target_type='project' AND NEW.expected_project_revision<>COALESCE(
    (SELECT revision FROM project_selection_policy_configurations p WHERE p.project_id=NEW.project_id),0
  ) THEN RAISE(ABORT,'SELECTION_POLICY_REVISION_CONFLICT') END;
  SELECT CASE WHEN NEW.target_type='album' AND (
    NEW.expected_album_revision<>COALESCE(
      (SELECT revision FROM album_selection_policy_configurations a WHERE a.album_id=NEW.album_id),0
    )
    OR NEW.expected_project_revision<>COALESCE(
      (SELECT revision FROM project_selection_policy_configurations p WHERE p.project_id=NEW.project_id),0
    )
  ) THEN RAISE(ABORT,'SELECTION_POLICY_REVISION_CONFLICT') END;
  SELECT CASE WHEN NEW.target_type='project' AND NEW.maximum IS NOT NULL AND EXISTS(
    SELECT 1 FROM guest_selection_round_state r
    JOIN albums a ON a.id=r.album_id AND a.workspace_id=r.workspace_id AND a.project_id=r.project_id
    LEFT JOIN album_selection_policy_configurations ac ON ac.album_id=a.id
    WHERE r.project_id=NEW.project_id AND r.status='open'
      AND NOT EXISTS (SELECT 1 FROM invite_creation_commands own WHERE own.invite_id=r.invite_id AND json_type(own.payload_json,'$.pickRange')='object')
      AND COALESCE(ac.configuration,'inherit')='inherit'
      AND (SELECT count(*) FROM guest_selection_state st
        WHERE st.invite_id=r.invite_id AND st.guest_id=r.guest_id AND st.album_id=r.album_id)>NEW.maximum
  ) THEN RAISE(ABORT,'SELECTION_POLICY_BELOW_CURRENT') END;
  SELECT CASE WHEN NEW.target_type='album' AND (
    CASE WHEN NEW.configuration='override' THEN NEW.maximum
      ELSE COALESCE((SELECT p.maximum FROM project_selection_policy_configurations p
        WHERE p.project_id=NEW.project_id),NULL) END
  ) IS NOT NULL AND EXISTS(
    SELECT 1 FROM guest_selection_round_state r
    WHERE r.album_id=NEW.album_id AND r.status='open'
      AND NOT EXISTS (SELECT 1 FROM invite_creation_commands own WHERE own.invite_id=r.invite_id AND json_type(own.payload_json,'$.pickRange')='object')
      AND (SELECT count(*) FROM guest_selection_state st
        WHERE st.invite_id=r.invite_id AND st.guest_id=r.guest_id AND st.album_id=r.album_id)>
        CASE WHEN NEW.configuration='override' THEN NEW.maximum
          ELSE COALESCE((SELECT p.maximum FROM project_selection_policy_configurations p
            WHERE p.project_id=NEW.project_id),NULL) END
  ) THEN RAISE(ABORT,'SELECTION_POLICY_BELOW_CURRENT') END;
  SELECT CASE WHEN NEW.created_at_ms<unixepoch('subsec')*1000-60000
    OR NEW.created_at_ms>unixepoch('subsec')*1000+1000
    THEN RAISE(ABORT,'INVALID_TIMESTAMP') END;
END;
