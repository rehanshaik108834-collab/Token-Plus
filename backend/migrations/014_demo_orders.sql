ALTER TABLE store.orders ADD COLUMN demo_org uuid REFERENCES organizations(org_id) ON DELETE CASCADE;
ALTER TABLE store.receipts DROP CONSTRAINT receipts_order_id_fkey;
ALTER TABLE store.receipts ADD FOREIGN KEY(order_id) REFERENCES store.orders(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX demo_single_refund ON refunds(org_id) WHERE authority='demo';
CREATE VIEW demo_authority AS
  SELECT f.operation FROM refunds f
  JOIN organizations o ON o.org_id=f.org_id
  JOIN agent_runs r ON (r.org_id,r.project,r.id)=(f.org_id,f.project,f.run)
  WHERE o.demo_until>clock_timestamp() AND f.expires<=o.demo_until AND f.amount=75000
    AND f.authority='demo' AND f.reviewer='visitor' AND r.issuer='demo' AND r.subject='sample-agent';
GRANT SELECT ON demo_authority TO tp_worker;
