ALTER TABLE attempts ADD COLUMN billing_ref uuid,
  ADD COLUMN checks integer NOT NULL DEFAULT 0 CHECK(checks BETWEEN 0 AND 3),
  ADD COLUMN check_after timestamptz,
  ADD COLUMN claim uuid,
  ADD COLUMN check_error text CHECK(check_error IN ('missing','invalid','unavailable')),
  ADD COLUMN requeued_by text;
ALTER TABLE attempts ALTER COLUMN billing_ref SET DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX attempt_reference ON attempts(billing_ref) WHERE billing_ref IS NOT NULL;
CREATE INDEX reconciliation_due ON attempts(coalesce(check_after,review_after))
  WHERE actual IS NULL AND billing_ref IS NOT NULL AND checks<3;
CREATE INDEX reconciliation_age ON attempts(review_after) WHERE actual IS NULL;
GRANT UPDATE(checks,check_after,claim,check_error,requeued_by) ON attempts TO tp_access;
GRANT UPDATE(checks,check_after,claim,check_error,actual,evidence,resolved_by) ON attempts TO tp_settler;
GRANT CREATE ON SCHEMA public TO tp_settler;

-- A committed claim survives worker loss. Expiry permits a fresh, read-only lookup.
CREATE FUNCTION public.claim_usage() RETURNS TABLE(ref uuid, token uuid, source text, ceiling integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $claim$
    WITH due AS (
      SELECT billing_ref FROM public.attempts
      WHERE actual IS NULL AND billing_ref IS NOT NULL AND checks<3
        AND provider IN ('mock-a','mock-b') AND rate_version='sim-inr-v1'
        AND review_after<=now() AND coalesce(check_after,review_after)<=now()
      ORDER BY coalesce(check_after,review_after),billing_ref LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE public.attempts a SET claim=gen_random_uuid(),check_after=now()+interval '15 seconds'
    FROM due WHERE a.billing_ref=due.billing_ref
    RETURNING a.billing_ref,a.claim,a.provider,a.maximum
  $claim$;
CREATE FUNCTION public.finish_usage(uuid,uuid,integer,text) RETURNS TABLE(tries integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $finish$
    UPDATE public.attempts SET checks=checks+1,claim=NULL,check_error=$4,
      check_after=CASE WHEN $3 IS NULL AND checks<2 THEN now()+interval '5 seconds'*(1<<checks) END,
      actual=$3,
      evidence=CASE WHEN $3 IS NOT NULL THEN provider||':'||billing_ref::text END,
      resolved_by=CASE WHEN $3 IS NOT NULL THEN 'billing-worker' END
    WHERE billing_ref=$1 AND claim=$2 AND actual IS NULL AND checks<3 AND check_after>now()
      AND (($3 BETWEEN 0 AND maximum AND $4 IS NULL) OR ($3 IS NULL AND $4 IS NOT NULL))
    RETURNING checks
  $finish$;
CREATE FUNCTION public.overdue_usage() RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $age$
    SELECT count(*) FROM public.attempts WHERE actual IS NULL AND review_after<=now()-interval '5 minutes'
  $age$;
REVOKE ALL ON FUNCTION public.claim_usage(),public.finish_usage(uuid,uuid,integer,text),public.overdue_usage() FROM PUBLIC;
ALTER FUNCTION public.claim_usage() OWNER TO tp_settler;
ALTER FUNCTION public.finish_usage(uuid,uuid,integer,text) OWNER TO tp_settler;
ALTER FUNCTION public.overdue_usage() OWNER TO tp_settler;
REVOKE CREATE ON SCHEMA public FROM tp_settler;
GRANT EXECUTE ON FUNCTION public.claim_usage(),public.finish_usage(uuid,uuid,integer,text),public.overdue_usage() TO tp_worker;
