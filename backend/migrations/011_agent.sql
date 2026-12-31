CREATE TABLE agent_runs (
  org_id uuid, project uuid, id uuid DEFAULT gen_random_uuid(), issuer text NOT NULL, subject text NOT NULL,
  calls int DEFAULT 0, cost int DEFAULT 0, failures int DEFAULT 0, fingerprint text, stopped text,
  expires timestamptz NOT NULL DEFAULT now()+interval '2 minutes',
  PRIMARY KEY(org_id,project,id), FOREIGN KEY(org_id,project) REFERENCES projects ON DELETE CASCADE
);
CREATE TABLE refunds (
  org_id uuid, project uuid, run uuid NOT NULL, operation uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer text NOT NULL, order_id uuid NOT NULL, amount int NOT NULL CHECK(amount BETWEEN 1 AND 75000),
  reason text NOT NULL, state text NOT NULL DEFAULT 'pending', created timestamptz NOT NULL DEFAULT now(),
  expires timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
  reviewer text, authority text, attempt int NOT NULL DEFAULT 0 CHECK(attempt BETWEEN 0 AND 2),
  due timestamptz DEFAULT now(), checks int DEFAULT 0,
  FOREIGN KEY(org_id,project,run) REFERENCES agent_runs ON DELETE CASCADE,
  UNIQUE(org_id,project,run), UNIQUE(org_id,project,operation)
);
CREATE INDEX refund_jobs ON refunds(due) WHERE state IN ('approved','checking','retry','pending');
CREATE TABLE refund_history (
  org_id uuid, project uuid, operation uuid, state text NOT NULL, actor text NOT NULL,
  at timestamptz DEFAULT clock_timestamp(),
  FOREIGN KEY(org_id,project,operation) REFERENCES refunds(org_id,project,operation) ON DELETE CASCADE
);
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE refund_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY isolate ON agent_runs TO tp_access USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
CREATE POLICY isolate ON refunds TO tp_access USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
CREATE POLICY isolate ON refund_history TO tp_access USING (org_id=NULLIF(current_setting('tp.org',true),'')::uuid);
CREATE POLICY jobs ON refunds TO tp_worker USING (true);
CREATE POLICY history ON refund_history FOR INSERT TO tp_worker WITH CHECK (true);
GRANT SELECT,INSERT,UPDATE ON agent_runs TO tp_access;
GRANT SELECT,INSERT,UPDATE(state,reviewer,authority) ON refunds TO tp_access;
GRANT SELECT,INSERT ON refund_history TO tp_access;
GRANT SELECT,UPDATE(state,attempt,due,checks) ON refunds TO tp_worker;
GRANT INSERT ON refund_history TO tp_worker;
CREATE VIEW refund_authority AS
SELECT f.operation FROM refunds f JOIN agent_runs r ON (r.org_id,r.project,r.id)=(f.org_id,f.project,f.run)
JOIN organizations o ON o.org_id=f.org_id
JOIN memberships a ON (a.org_id,a.issuer,a.subject)=(f.org_id,r.issuer,r.subject)
JOIN memberships b ON (b.org_id,b.issuer,b.subject)=(f.org_id,f.authority,f.reviewer)
WHERE o.demo_until IS NULL AND b.role IN ('owner','reviewer') AND (a.issuer,a.subject)<>(b.issuer,b.subject)
AND (a.role='owner' OR (a.role='developer' AND EXISTS (
 SELECT 1 FROM project_grants g WHERE (g.org_id,g.project_id,g.issuer,g.subject)=(f.org_id,f.project,a.issuer,a.subject))));
GRANT SELECT ON refund_authority TO tp_worker;
