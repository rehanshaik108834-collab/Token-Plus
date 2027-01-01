-- Trace context travels with the durable attempt, even if settlement finishes
-- before request history. Only the worker can call this claim-and-charge function.
ALTER TABLE attempts ADD COLUMN trace_parent text
  CHECK (trace_parent IS NULL OR trace_parent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-01$');
GRANT INSERT(trace_parent) ON attempts TO tp_access;
GRANT CREATE ON SCHEMA public TO tp_settler;
CREATE FUNCTION public.settle_traced_attempt() RETURNS TABLE(parent_context text)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $settle$
    WITH job AS (
      SELECT org_id,project,id FROM public.attempts
      WHERE actual IS NOT NULL AND NOT processed
      ORDER BY org_id,project,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ), settled AS (
      UPDATE public.attempts a SET processed=true FROM job j
      WHERE (a.org_id,a.project,a.id)=(j.org_id,j.project,j.id)
      RETURNING a.org_id,a.project,a.maximum,a.actual,a.trace_parent
    )
    UPDATE public.budgets b SET held=b.held-s.maximum, spent=b.spent+s.actual
    FROM settled s WHERE (b.org_id,b.project)=(s.org_id,s.project)
    RETURNING s.trace_parent
  $settle$;
REVOKE ALL ON FUNCTION public.settle_traced_attempt() FROM PUBLIC;
ALTER FUNCTION public.settle_traced_attempt() OWNER TO tp_settler;
REVOKE CREATE ON SCHEMA public FROM tp_settler;
GRANT EXECUTE ON FUNCTION public.settle_traced_attempt() TO tp_worker;

-- Preserve the boolean interface for existing workers during rolling updates.
CREATE OR REPLACE FUNCTION public.settle_next_attempt() RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $legacy$
    SELECT count(*)=1 FROM public.settle_traced_attempt()
  $legacy$;
