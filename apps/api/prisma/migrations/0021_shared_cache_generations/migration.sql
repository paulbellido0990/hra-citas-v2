BEGIN;
-- SPEC-009 R3/R4/U2. Technical generations, never business authorization.
CREATE TYPE "CacheGenerationFamily" AS ENUM ('specialties','rooms','offer_control','offer_shard');

CREATE TABLE cache_generations (
  establishment_id uuid NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  family "CacheGenerationFamily" NOT NULL,
  shard smallint NOT NULL,
  generation bigint NOT NULL DEFAULT 1 CHECK (generation > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (establishment_id,family,shard),
  CONSTRAINT cache_generations_shard_check CHECK (
    (family='offer_shard' AND shard BETWEEN 0 AND 63)
    OR (family<>'offer_shard' AND shard=0)
  )
);
REVOKE ALL ON cache_generations FROM PUBLIC;

-- Explicit installation/seed step, never callable by the API role or lazily
-- from a read. Existing rows and generations are never reset by bootstrap.
CREATE FUNCTION spec009_bootstrap_cache_generations(p_hra uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE present integer;
BEGIN
  PERFORM 1 FROM public.hra_establishment WHERE id=p_hra FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing synthetic HRA bootstrap target' USING ERRCODE='23503'; END IF;
  SELECT count(*) INTO present FROM public.cache_generations WHERE establishment_id=p_hra;
  IF present=0 THEN
    INSERT INTO public.cache_generations(establishment_id,family,shard,generation)
    SELECT p_hra,family,shard,1 FROM (
      SELECT 'specialties'::public."CacheGenerationFamily" AS family,0::smallint AS shard
      UNION ALL SELECT 'rooms'::public."CacheGenerationFamily",0::smallint
      UNION ALL SELECT 'offer_control'::public."CacheGenerationFamily",0::smallint
      UNION ALL SELECT 'offer_shard'::public."CacheGenerationFamily",generate_series(0,63)::smallint
    ) initial;
  ELSIF present<>67 THEN
    RAISE EXCEPTION 'Incomplete generation bootstrap requires explicit repair' USING ERRCODE='23514';
  END IF;
END $$;

CREATE FUNCTION spec009_schedule_shard(p_schedule uuid) RETURNS smallint
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT (('x' || substr(md5(lower(p_schedule::text)),1,8))::bit(32)::bigint % 64)::smallint
$$;

-- One trigger invocation per statement, using transition relations for both
-- sides of a move. Only dependency keys are projected, never patient fields.
CREATE FUNCTION spec009_bump_cache_generations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  columns_sql text;
  changed_sql text;
  targets_sql text;
  key record;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'hra_establishment' THEN columns_sql := 'id';
    WHEN 'schedules' THEN columns_sql := 'id,establishment_id';
    WHEN 'physician_specialties','physician_availability' THEN columns_sql := 'physician_id';
    WHEN 'scheduling_shift_windows','scheduling_calendar_overrides' THEN columns_sql := 'policy_id';
    WHEN 'schedule_revisions','schedule_revision_slots','availability_slots','schedule_occupancies' THEN columns_sql := 'schedule_id';
    WHEN 'slot_suppressions','appointment_occupancies' THEN columns_sql := 'slot_id';
    ELSE columns_sql := 'establishment_id';
  END CASE;
  IF TG_OP='INSERT' THEN
    changed_sql := 'SELECT ' || columns_sql || ' FROM spec009_new_rows';
  ELSIF TG_OP='DELETE' THEN
    changed_sql := 'SELECT ' || columns_sql || ' FROM spec009_old_rows';
  ELSE
    changed_sql := 'SELECT ' || columns_sql || ' FROM spec009_old_rows UNION SELECT ' || columns_sql || ' FROM spec009_new_rows';
  END IF;

  CASE TG_TABLE_NAME
    WHEN 'specialties' THEN
      targets_sql := format('SELECT c.establishment_id,f.family::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c CROSS JOIN (VALUES (''specialties''),(''offer_control'')) f(family)',changed_sql);
    WHEN 'consultation_rooms' THEN
      targets_sql := format('SELECT c.establishment_id,f.family::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c CROSS JOIN (VALUES (''rooms''),(''offer_control'')) f(family)',changed_sql);
    WHEN 'hra_establishment' THEN
      targets_sql := format('SELECT c.id AS establishment_id,''offer_control''::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c',changed_sql);
    WHEN 'physician_specialties','physician_availability' THEN
      targets_sql := format('SELECT p.establishment_id,''offer_control''::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c JOIN public.physicians p ON p.id=c.physician_id',changed_sql);
    WHEN 'scheduling_shift_windows','scheduling_calendar_overrides' THEN
      targets_sql := format('SELECT p.establishment_id,''offer_control''::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c JOIN public.scheduling_policy_revisions p ON p.id=c.policy_id',changed_sql);
    WHEN 'schedules' THEN
      targets_sql := format('SELECT c.establishment_id,''offer_shard''::public."CacheGenerationFamily" AS family,public.spec009_schedule_shard(c.id) AS shard FROM (%s) c',changed_sql);
    WHEN 'schedule_revisions','schedule_revision_slots','availability_slots','schedule_occupancies' THEN
      targets_sql := format('SELECT s.establishment_id,''offer_shard''::public."CacheGenerationFamily" AS family,public.spec009_schedule_shard(s.id) AS shard FROM (%s) c JOIN public.schedules s ON s.id=c.schedule_id',changed_sql);
    WHEN 'slot_suppressions','appointment_occupancies' THEN
      targets_sql := format('SELECT s.establishment_id,''offer_shard''::public."CacheGenerationFamily" AS family,public.spec009_schedule_shard(s.id) AS shard FROM (%s) c JOIN public.availability_slots a ON a.id=c.slot_id JOIN public.schedules s ON s.id=a.schedule_id',changed_sql);
      -- A deferred/direct TEST writer with no resolvable parent conservatively
      -- invalidates control. A parent mutation is independently covered too.
      targets_sql := targets_sql || format(' UNION SELECT h.id,''offer_control''::public."CacheGenerationFamily",0::smallint FROM public.hra_establishment h WHERE EXISTS (SELECT 1 FROM (%s) c LEFT JOIN public.availability_slots a ON a.id=c.slot_id WHERE a.id IS NULL)',changed_sql);
    ELSE
      targets_sql := format('SELECT c.establishment_id,''offer_control''::public."CacheGenerationFamily" AS family,0::smallint AS shard FROM (%s) c',changed_sql);
  END CASE;

  -- A single canonical order for every writer, including both ends of moves.
  -- Bootstrap absence never causes lazy initialization. Readers bypass it and
  -- Start/Ready must reject an incomplete installation.
  FOR key IN EXECUTE 'SELECT DISTINCT establishment_id,family,shard FROM (' || targets_sql || ') affected ORDER BY family,shard,establishment_id'
  LOOP
    UPDATE public.cache_generations
      SET generation=generation+1,updated_at=clock_timestamp()
      WHERE establishment_id=key.establishment_id AND family=key.family AND shard=key.shard;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION spec009_bump_cache_generations() FROM PUBLIC;

DO $$ DECLARE source text;
BEGIN
  FOREACH source IN ARRAY ARRAY[
    'specialties','consultation_rooms','hra_establishment','physicians',
    'physician_specialties','physician_availability','scheduling_policy_revisions',
    'scheduling_shift_windows','scheduling_calendar_overrides','schedules',
    'schedule_revisions','schedule_revision_slots','availability_slots',
    'schedule_occupancies','schedule_exceptions','slot_suppressions','appointment_occupancies'
  ] LOOP
    EXECUTE format('CREATE TRIGGER spec009_cache_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS spec009_new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.spec009_bump_cache_generations()',source);
    EXECUTE format('CREATE TRIGGER spec009_cache_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS spec009_old_rows NEW TABLE AS spec009_new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.spec009_bump_cache_generations()',source);
    EXECUTE format('CREATE TRIGGER spec009_cache_delete AFTER DELETE ON public.%I REFERENCING OLD TABLE AS spec009_old_rows FOR EACH STATEMENT EXECUTE FUNCTION public.spec009_bump_cache_generations()',source);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION spec009_bootstrap_cache_generations(uuid) FROM PUBLIC;

DO $$ DECLARE hra record;
BEGIN
  FOR hra IN SELECT id FROM public.hra_establishment ORDER BY id LOOP
    PERFORM public.spec009_bootstrap_cache_generations(hra.id);
  END LOOP;
END $$;

COMMIT;
