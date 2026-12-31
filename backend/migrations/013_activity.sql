CREATE TABLE request_history (
  org_id uuid, project uuid, id uuid, trace text NOT NULL, route text NOT NULL,
  status int NOT NULL, outcome text NOT NULL, cache text NOT NULL, fault text,
  elapsed int NOT NULL, events jsonb NOT NULL, recorded timestamptz DEFAULT now(),
  PRIMARY KEY(org_id,project,id),
  FOREIGN KEY(org_id,project) REFERENCES projects ON DELETE CASCADE
);
CREATE INDEX history_recent ON request_history(org_id,project,recorded DESC);
CREATE INDEX history_trace ON request_history(org_id,project,trace);
CREATE INDEX usage_recent ON attempts(org_id,project,created_at DESC);
ALTER TABLE request_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON request_history TO tp_access USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
GRANT INSERT,SELECT ON request_history TO tp_access;
