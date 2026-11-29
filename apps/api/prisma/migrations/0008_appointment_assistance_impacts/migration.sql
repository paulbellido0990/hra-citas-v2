BEGIN;

CREATE TYPE "AppointmentImpactCause" AS ENUM ('AGENDA', 'CATALOGO', 'CAPACIDAD', 'POLITICA', 'VENCIMIENTO');
CREATE TYPE "AssistancePurpose" AS ENUM ('BOOK', 'IMPACT_RESCHEDULE', 'IMPACT_RESOLVE');

CREATE TABLE appointment_impacts (
  id uuid PRIMARY KEY,
  appointment_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  cause_kind "AppointmentImpactCause" NOT NULL,
  cause_key text NOT NULL CHECK (cause_key ~ '^[a-zA-Z0-9:_-]{1,100}$'),
  effective_at timestamptz NOT NULL,
  detected_at timestamptz NOT NULL,
  resolved_at timestamptz,
  UNIQUE (appointment_id, assignment_id, cause_kind, cause_key, effective_at),
  UNIQUE (id, appointment_id, assignment_id),
  FOREIGN KEY (appointment_id, assignment_id)
    REFERENCES appointment_assignments(appointment_id, id) ON DELETE RESTRICT,
  CHECK (detected_at >= effective_at),
  CHECK (resolved_at IS NULL OR resolved_at >= effective_at)
);

CREATE TABLE appointment_assistance_grants (
  id uuid PRIMARY KEY,
  patient_id uuid NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
  holder_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  employee_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  purpose "AssistancePurpose" NOT NULL,
  appointment_id uuid,
  source_assignment_id uuid,
  expected_version integer,
  target_slot_id uuid NOT NULL REFERENCES availability_slots(id) ON DELETE RESTRICT,
  modality "AppointmentModality" NOT NULL,
  confirmed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  consumed_at timestamptz,
  result_appointment_id uuid,
  impact_id uuid,
  demo_terms_accepted boolean,
  FOREIGN KEY (appointment_id, patient_id)
    REFERENCES appointments(id, patient_id) ON DELETE RESTRICT,
  FOREIGN KEY (appointment_id, source_assignment_id)
    REFERENCES appointment_assignments(appointment_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (result_appointment_id, patient_id)
    REFERENCES appointments(id, patient_id) ON DELETE RESTRICT,
  FOREIGN KEY (impact_id, appointment_id, source_assignment_id)
    REFERENCES appointment_impacts(id, appointment_id, assignment_id) ON DELETE RESTRICT,
  CHECK (holder_account_id <> employee_account_id AND expires_at > confirmed_at),
  CHECK (revoked_at IS NULL OR revoked_at >= confirmed_at AND revoked_at < expires_at),
  CHECK (consumed_at IS NULL OR consumed_at >= confirmed_at AND consumed_at < expires_at),
  CHECK (revoked_at IS NULL OR consumed_at IS NULL),
  CHECK ((consumed_at IS NULL) = (result_appointment_id IS NULL)),
  CHECK (purpose = 'BOOK' AND appointment_id IS NULL AND source_assignment_id IS NULL
    AND expected_version IS NULL AND impact_id IS NULL OR
    purpose <> 'BOOK' AND appointment_id IS NOT NULL AND source_assignment_id IS NOT NULL
    AND expected_version IS NOT NULL AND expected_version > 0
    AND (purpose = 'IMPACT_RESCHEDULE') = (impact_id IS NOT NULL)
    AND (result_appointment_id IS NULL OR result_appointment_id = appointment_id)),
  CHECK (purpose = 'BOOK' AND modality = 'PARTICULAR' AND demo_terms_accepted IS TRUE OR
    (purpose <> 'BOOK' OR modality <> 'PARTICULAR') AND demo_terms_accepted IS NULL)
);

CREATE TABLE appointment_grant_impacts (
  grant_id uuid NOT NULL REFERENCES appointment_assistance_grants(id) ON DELETE RESTRICT,
  impact_id uuid NOT NULL REFERENCES appointment_impacts(id) ON DELETE RESTRICT,
  PRIMARY KEY (grant_id, impact_id)
);

CREATE FUNCTION guard_appointment_grant() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Grant must be retained' USING ERRCODE = '23514';
  END IF;
  IF OLD.revoked_at IS NOT NULL OR OLD.consumed_at IS NOT NULL OR
      (NEW.revoked_at IS NULL AND NEW.consumed_at IS NULL) OR
      (to_jsonb(NEW) - ARRAY['revoked_at', 'consumed_at', 'result_appointment_id'])
        IS DISTINCT FROM
      (to_jsonb(OLD) - ARRAY['revoked_at', 'consumed_at', 'result_appointment_id']) THEN
    RAISE EXCEPTION 'Invalid grant transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_grant_transition BEFORE UPDATE OR DELETE ON appointment_assistance_grants
  FOR EACH ROW EXECUTE FUNCTION guard_appointment_grant();

CREATE FUNCTION check_appointment_grant_impact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM appointment_assistance_grants g
    JOIN appointment_impacts i ON i.appointment_id = g.appointment_id
      AND i.assignment_id = g.source_assignment_id
    WHERE g.id = NEW.grant_id AND i.id = NEW.impact_id AND g.purpose = 'IMPACT_RESOLVE'
      AND g.consumed_at IS NULL AND g.revoked_at IS NULL
      AND g.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'Grant impact assignment mismatch' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_grant_impact_scope BEFORE INSERT ON appointment_grant_impacts
  FOR EACH ROW EXECUTE FUNCTION check_appointment_grant_impact();
CREATE TRIGGER appointment_grant_impact_immutable BEFORE UPDATE OR DELETE ON appointment_grant_impacts
  FOR EACH ROW EXECUTE FUNCTION reject_appointment_history_mutation();

CREATE FUNCTION require_resolution_impact_set() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.purpose = 'IMPACT_RESOLVE' AND NOT EXISTS (
    SELECT 1 FROM appointment_grant_impacts gi
    JOIN appointment_assignments a ON a.id = NEW.source_assignment_id
    WHERE gi.grant_id = NEW.id AND a.slot_id = NEW.target_slot_id
  ) THEN
    RAISE EXCEPTION 'A resolution grant needs its original slot and impact set' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER appointment_grant_references
  AFTER INSERT ON appointment_assistance_grants DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION require_resolution_impact_set();

CREATE FUNCTION guard_appointment_impact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Impact history must be retained' USING ERRCODE = '23514';
  END IF;
  IF OLD.resolved_at IS NOT NULL OR NEW.resolved_at IS NULL OR
      (to_jsonb(NEW) - 'resolved_at') IS DISTINCT FROM (to_jsonb(OLD) - 'resolved_at') THEN
    RAISE EXCEPTION 'Invalid appointment impact transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_impact_transition BEFORE UPDATE OR DELETE ON appointment_impacts
  FOR EACH ROW EXECUTE FUNCTION guard_appointment_impact();

COMMIT;
