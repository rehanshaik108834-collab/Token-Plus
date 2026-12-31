CREATE ROLE tp_orders LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
CREATE SCHEMA store;
CREATE TABLE store.orders (
  org uuid, project uuid, customer text, id uuid DEFAULT gen_random_uuid(),
  balance int NOT NULL DEFAULT 75000 CHECK(balance BETWEEN 0 AND 75000),
  PRIMARY KEY(org,project,customer), UNIQUE(id)
);
CREATE TABLE store.receipts (
  operation uuid PRIMARY KEY, order_id uuid REFERENCES store.orders(id),
  amount int NOT NULL, reason text NOT NULL, attempt int NOT NULL CHECK(attempt IN (1,2)),
  result text NOT NULL CHECK(result IN ('paid','unchanged','denied')),
  balance int NOT NULL, recorded_at timestamptz DEFAULT now()
);
GRANT USAGE ON SCHEMA store TO tp_orders;
GRANT SELECT,INSERT,UPDATE(balance) ON store.orders TO tp_orders;
GRANT SELECT,INSERT,UPDATE(attempt,result,balance,recorded_at) ON store.receipts TO tp_orders;
