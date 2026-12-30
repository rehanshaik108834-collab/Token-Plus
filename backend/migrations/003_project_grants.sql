CREATE TABLE project_grants (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL,
  PRIMARY KEY (org_id, project_id, issuer, subject),
  FOREIGN KEY (org_id, project_id) REFERENCES projects ON DELETE CASCADE,
  FOREIGN KEY (org_id, issuer, subject) REFERENCES memberships ON DELETE CASCADE
);
CREATE INDEX grants_by_member ON project_grants(org_id, issuer, subject, project_id);
ALTER TABLE project_grants ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON project_grants TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
GRANT SELECT, INSERT, DELETE ON project_grants TO tp_access;
