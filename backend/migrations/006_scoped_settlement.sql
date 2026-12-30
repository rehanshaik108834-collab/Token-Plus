-- A populated prototype table has no trustworthy tenant mapping.
-- Adding NOT NULL with no default refuses such an upgrade without changing the data.
ALTER TABLE attempts DROP CONSTRAINT attempts_project_fkey, DROP CONSTRAINT attempts_pkey;
ALTER TABLE budgets DROP CONSTRAINT budgets_pkey;
ALTER TABLE budgets ADD COLUMN org_id uuid NOT NULL,
  ALTER COLUMN project TYPE uuid USING project::uuid,
  ADD PRIMARY KEY (org_id,project),
  ADD FOREIGN KEY (org_id,project) REFERENCES projects(org_id,id) ON DELETE CASCADE;
ALTER TABLE attempts ADD COLUMN org_id uuid NOT NULL,
  ALTER COLUMN project TYPE uuid USING project::uuid,
  ADD PRIMARY KEY (org_id,project,id),
  ADD FOREIGN KEY (org_id,project) REFERENCES budgets(org_id,project) ON DELETE CASCADE;
CREATE INDEX pending_settlement ON attempts(org_id,project,id)
  WHERE actual IS NOT NULL AND NOT processed;

REVOKE SELECT,UPDATE(processed) ON attempts FROM tp_worker;
REVOKE SELECT(project,held,spent),UPDATE(held,spent) ON budgets FROM tp_worker;
CREATE ROLE tp_settler NOLOGIN NOBYPASSRLS;
GRANT USAGE,CREATE ON SCHEMA public TO tp_settler;
GRANT SELECT,UPDATE(processed) ON attempts TO tp_settler;
GRANT SELECT(org_id,project,held,spent),UPDATE(held,spent) ON budgets TO tp_settler;

CREATE FUNCTION public.settle_next_attempt() RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $settle$
    WITH job AS (
      SELECT org_id,project,id FROM public.attempts
      WHERE actual IS NOT NULL AND NOT processed
      ORDER BY org_id,project,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ), settled AS (
      UPDATE public.attempts a SET processed=true FROM job j
      WHERE (a.org_id,a.project,a.id)=(j.org_id,j.project,j.id)
      RETURNING a.org_id,a.project,a.maximum,a.actual
    ), charged AS (
      UPDATE public.budgets b SET held=b.held-s.maximum, spent=b.spent+s.actual
      FROM settled s WHERE (b.org_id,b.project)=(s.org_id,s.project)
      RETURNING b.project
    )
    SELECT EXISTS (SELECT 1 FROM charged)
  $settle$;
REVOKE ALL ON FUNCTION public.settle_next_attempt() FROM PUBLIC;
ALTER FUNCTION public.settle_next_attempt() OWNER TO tp_settler;
REVOKE CREATE ON SCHEMA public FROM tp_settler;
GRANT EXECUTE ON FUNCTION public.settle_next_attempt() TO tp_worker;
