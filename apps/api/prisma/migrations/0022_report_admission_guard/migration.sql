BEGIN;
-- Technical admission ownership outlives report transactions and HTTP requests.
CREATE TABLE report_admission_guard (
  establishment_id uuid NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 4),
  token uuid,
  session_digest text CHECK (session_digest ~ '^[0-9a-f]{64}$'),
  owner_run_id uuid,
  owner_instance_id uuid,
  acquired_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(establishment_id,slot),
  CONSTRAINT report_guard_complete_ownership CHECK (
    (token IS NULL AND session_digest IS NULL AND owner_run_id IS NULL AND owner_instance_id IS NULL AND acquired_at IS NULL)
    OR (token IS NOT NULL AND session_digest IS NOT NULL AND owner_run_id IS NOT NULL AND owner_instance_id IS NOT NULL AND acquired_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX report_guard_session_unique ON report_admission_guard(establishment_id,session_digest) WHERE session_digest IS NOT NULL;
CREATE UNIQUE INDEX report_guard_token_unique ON report_admission_guard(token) WHERE token IS NOT NULL;
REVOKE ALL ON report_admission_guard FROM PUBLIC;

CREATE FUNCTION spec009_report_guard_transition() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.token IS NOT NULL AND NEW.token IS NOT NULL AND
     ROW(OLD.token,OLD.session_digest,OLD.owner_run_id,OLD.owner_instance_id,OLD.acquired_at)
     IS DISTINCT FROM ROW(NEW.token,NEW.session_digest,NEW.owner_run_id,NEW.owner_instance_id,NEW.acquired_at) THEN
    RAISE EXCEPTION 'Occupied report guard cannot change ownership' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION spec009_report_guard_transition() FROM PUBLIC;
CREATE TRIGGER spec009_report_guard_transition BEFORE UPDATE ON report_admission_guard
FOR EACH ROW EXECUTE FUNCTION spec009_report_guard_transition();

CREATE FUNCTION spec009_bootstrap_report_guards(p_hra uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE present integer;
BEGIN
  -- Same installation order as 0021; no lazy bootstrap by the API role.
  PERFORM public.spec009_bootstrap_cache_generations(p_hra);
  SELECT count(*) INTO present FROM public.report_admission_guard WHERE establishment_id=p_hra;
  IF present=0 THEN
    INSERT INTO public.report_admission_guard(establishment_id,slot)
    SELECT p_hra,generate_series(1,4)::smallint;
  ELSIF present<>4 THEN
    RAISE EXCEPTION 'Incomplete report guard bootstrap requires explicit repair' USING ERRCODE='23514';
  END IF;
END $$;
REVOKE ALL ON FUNCTION spec009_bootstrap_report_guards(uuid) FROM PUBLIC;

CREATE FUNCTION spec009_claim_report_guard(p_hra uuid,p_digest text,p_token uuid,p_run uuid,p_instance uuid)
RETURNS SETOF report_admission_guard
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE chosen smallint;
BEGIN
  IF p_hra IS NULL OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$' OR p_token IS NULL OR p_run IS NULL OR p_instance IS NULL THEN
    RAISE EXCEPTION 'Invalid technical guard identity' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM public.cache_generations WHERE establishment_id=p_hra)<>67
     OR (SELECT count(*) FROM public.report_admission_guard WHERE establishment_id=p_hra)<>4 THEN
    RAISE EXCEPTION 'Incomplete report admission bootstrap' USING ERRCODE='23514';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('spec009-report-session-v1|' || p_hra::text || '|' || p_digest,0)) THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.report_admission_guard WHERE establishment_id=p_hra AND session_digest=p_digest) THEN RETURN; END IF;
  SELECT slot INTO chosen FROM public.report_admission_guard
    WHERE establishment_id=p_hra AND token IS NULL ORDER BY slot FOR UPDATE SKIP LOCKED LIMIT 1;
  IF chosen IS NULL THEN RETURN; END IF;
  RETURN QUERY UPDATE public.report_admission_guard
    SET token=p_token,session_digest=p_digest,owner_run_id=p_run,owner_instance_id=p_instance,acquired_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE establishment_id=p_hra AND slot=chosen AND token IS NULL RETURNING *;
END $$;
REVOKE ALL ON FUNCTION spec009_claim_report_guard(uuid,text,uuid,uuid,uuid) FROM PUBLIC;

-- This primitive only verifies full ownership. Its caller must first prove all
-- protected work/checkouts ended; age and HTTP completion are never evidence.
CREATE FUNCTION spec009_release_report_guard(p_hra uuid,p_slot smallint,p_token uuid,p_run uuid,p_instance uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE released integer;
BEGIN
  UPDATE public.report_admission_guard
    SET token=NULL,session_digest=NULL,owner_run_id=NULL,owner_instance_id=NULL,acquired_at=NULL,updated_at=clock_timestamp()
    WHERE establishment_id=p_hra AND slot=p_slot AND token=p_token AND owner_run_id=p_run AND owner_instance_id=p_instance;
  GET DIAGNOSTICS released=ROW_COUNT;
  RETURN released=1;
END $$;
REVOKE ALL ON FUNCTION spec009_release_report_guard(uuid,smallint,uuid,uuid,uuid) FROM PUBLIC;

DO $$ DECLARE hra record;
BEGIN
  FOR hra IN SELECT id FROM public.hra_establishment ORDER BY id LOOP
    PERFORM public.spec009_bootstrap_report_guards(hra.id);
  END LOOP;
END $$;
COMMIT;
