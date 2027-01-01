CREATE TABLE security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_issuer text NOT NULL,
  actor_subject text NOT NULL,
  action text NOT NULL CHECK (action IN ('key.issue','key.rotate','key.revoke','provider.set','provider.remove')),
  project_id uuid,
  key_id uuid,
  replacement_id uuid,
  provider text CHECK (provider IN ('groq','gemini')),
  CHECK ((action='key.rotate')=(replacement_id IS NOT NULL)),
  CHECK (CASE WHEN action LIKE 'key.%' THEN project_id IS NOT NULL AND key_id IS NOT NULL AND provider IS NULL
    ELSE project_id IS NULL AND key_id IS NULL AND provider IS NOT NULL END)
);
CREATE INDEX security_events_history ON security_events(org_id,id DESC);
CREATE INDEX security_events_actor ON security_events(org_id,actor_issuer,actor_subject,occurred_at DESC);
ALTER TABLE security_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_events ON security_events TO tp_access
  USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
GRANT SELECT, INSERT(org_id,actor_issuer,actor_subject,action,project_id,key_id,replacement_id,provider)
  ON security_events TO tp_access;
