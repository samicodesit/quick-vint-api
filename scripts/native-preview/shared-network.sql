-- One closed test window. Apply after linked fronts. Preserve the global cap,
-- per-person eligibility, proof checks, cost reservations and all web limits.
-- An absolute deadline keeps restarts and subsequent requests from extending it.
DO $window$
DECLARE
  deadline timestamptz := now() + interval '21 days';
  rule record;
  body text;
BEGIN
  FOR rule IN SELECT * FROM (VALUES
    ('public.issue_native_signup(text,text)'::regprocedure,
      $match$issued_at>now()-interval '10 minutes')>=$match$, 12, 30),
    ('public.native_guest_step(uuid,uuid,text,jsonb)'::regprocedure,
      'FILTER(WHERE network_key=network)>=', 5, 20)
  ) AS rules(fn, marker, normal_limit, test_limit)
  LOOP
    SELECT pg_get_functiondef(oid) INTO STRICT body FROM pg_proc
      WHERE oid=rule.fn AND prosecdef;
    IF position('shared_network_deadline' IN body) <> 0 OR
       position(rule.marker || rule.normal_limit || chr(10) IN body)=0 THEN
      RAISE EXCEPTION 'Unexpected or already adjusted network limit in %', rule.fn;
    END IF;
    EXECUTE replace(body, rule.marker || rule.normal_limit || chr(10),
      rule.marker || format('CASE WHEN now() < %L::timestamptz THEN %s ELSE %s END /* shared_network_deadline */',
        deadline,rule.test_limit,rule.normal_limit) || chr(10));
  END LOOP;
END $window$;
