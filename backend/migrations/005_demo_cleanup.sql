CREATE INDEX organizations_expiry ON organizations (demo_until, org_id)
  WHERE demo_until IS NOT NULL;

CREATE ROLE tp_expiry NOLOGIN NOBYPASSRLS;
GRANT USAGE, CREATE ON SCHEMA public TO tp_expiry;
GRANT SELECT (org_id, demo_until), UPDATE (demo_until), DELETE ON organizations TO tp_expiry;
CREATE POLICY expired_only ON organizations TO tp_expiry
  USING (demo_until IS NOT NULL AND demo_until <= statement_timestamp())
  WITH CHECK (false);

CREATE FUNCTION public.purge_expired_demos() RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $cleanup$
    WITH expired AS (
      SELECT org_id FROM public.organizations
      WHERE demo_until <= statement_timestamp()
      ORDER BY demo_until, org_id LIMIT 100
      FOR UPDATE SKIP LOCKED
    ), removed AS (
      DELETE FROM public.organizations o USING expired e
      WHERE o.org_id=e.org_id AND o.demo_until <= statement_timestamp()
      RETURNING o.org_id
    )
    SELECT count(*)::integer FROM removed
  $cleanup$;
REVOKE ALL ON FUNCTION public.purge_expired_demos() FROM PUBLIC;
ALTER FUNCTION public.purge_expired_demos() OWNER TO tp_expiry;
REVOKE CREATE ON SCHEMA public FROM tp_expiry;
GRANT EXECUTE ON FUNCTION public.purge_expired_demos() TO tp_worker;
