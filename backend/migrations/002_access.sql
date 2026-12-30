CREATE TABLE organizations (
  org_id uuid PRIMARY KEY,
  name text NOT NULL,
  demo_until timestamptz
);
CREATE TABLE memberships (
  org_id uuid REFERENCES organizations ON DELETE CASCADE,
  issuer text NOT NULL,
  subject text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner','developer','reviewer','auditor')),
  PRIMARY KEY (org_id, issuer, subject)
);
CREATE TABLE projects (
  org_id uuid REFERENCES organizations ON DELETE CASCADE,
  id uuid NOT NULL,
  name text NOT NULL,
  PRIMARY KEY (org_id, id)
);
CREATE TABLE invitations (
  org_id uuid REFERENCES organizations ON DELETE CASCADE,
  digest text NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL,
  role text NOT NULL CHECK (role IN ('developer','reviewer','auditor')),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (org_id,digest)
);
CREATE TABLE virtual_keys (
  org_id uuid NOT NULL,
  project_id uuid NOT NULL,
  id uuid NOT NULL,
  digest text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY (org_id,id),
  UNIQUE (org_id,digest),
  FOREIGN KEY (org_id,project_id) REFERENCES projects ON DELETE CASCADE
);
CREATE TABLE provider_secrets (
  org_id uuid REFERENCES organizations ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('groq','gemini')),
  ciphertext text NOT NULL,
  PRIMARY KEY (org_id,provider)
);
CREATE ROLE tp_access NOLOGIN NOBYPASSRLS;
GRANT tp_access TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO tp_access;
GRANT SELECT, INSERT, UPDATE, DELETE ON organizations, memberships, projects, invitations, virtual_keys, provider_secrets TO tp_access;
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON organizations TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON memberships TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON projects TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON invitations TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
ALTER TABLE virtual_keys ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON virtual_keys TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
ALTER TABLE provider_secrets ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON provider_secrets TO tp_access
  USING (org_id = NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('tp.org',true),'')::uuid);
