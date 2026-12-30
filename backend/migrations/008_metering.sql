-- Local pricing uses 10,000 integer units per INR. A project has one lifetime cap.
ALTER TABLE attempts ADD COLUMN request_id uuid,
  ADD COLUMN provider text CHECK(provider IN ('mock-a','mock-b')),
  ADD COLUMN rate_version text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN review_after timestamptz,
  ADD COLUMN evidence text,
  ADD COLUMN resolved_by text;
CREATE UNIQUE INDEX request_provider ON attempts(org_id,project,request_id,provider);
CREATE INDEX awaiting_usage ON attempts(org_id,project,review_after) WHERE actual IS NULL;
INSERT INTO budgets(org_id,project,cap)
  SELECT org_id,id,500000 FROM projects ON CONFLICT DO NOTHING;

ALTER TABLE budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY metered_budget ON budgets TO tp_access
  USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
CREATE POLICY metered_attempt ON attempts TO tp_access
  USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid)
  WITH CHECK (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
CREATE POLICY settle_budget ON budgets TO tp_settler USING (true);
CREATE POLICY settle_attempt ON attempts TO tp_settler USING (true);
GRANT SELECT,INSERT(org_id,project,cap),UPDATE(cap,held) ON budgets TO tp_access;
GRANT SELECT,INSERT(org_id,project,id,maximum,request_id,provider,rate_version,review_after),
  UPDATE(actual,evidence,resolved_by) ON attempts TO tp_access;
