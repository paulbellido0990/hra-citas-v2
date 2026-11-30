ALTER TABLE appointments
  ADD COLUMN referral_id uuid,
  ADD CONSTRAINT appointment_referral_matches_patient
    FOREIGN KEY (referral_id, patient_id) REFERENCES referrals(id, patient_id) ON DELETE RESTRICT,
  ADD CONSTRAINT appointments_id_referral_id_key UNIQUE (id, referral_id);

-- PostgreSQL named the first unnamed table-level CHECK in 0005 appointments_check.
ALTER TABLE appointments DROP CONSTRAINT appointments_check;
ALTER TABLE appointments ADD CONSTRAINT appointment_modality_boundary CHECK (
  (modality = 'SIS' AND referral_id IS NULL AND demo_terms_accepted IS NULL) OR
  (modality = 'PARTICULAR' AND referral_id IS NULL AND demo_terms_accepted IS TRUE) OR
  (modality = 'REFERRED' AND referral_id IS NOT NULL AND demo_terms_accepted IS NULL AND channel = 'ASSISTED')
);
CREATE UNIQUE INDEX appointment_active_referral_key ON appointments(referral_id)
  WHERE referral_id IS NOT NULL AND state <> 'CANCELLED';

CREATE FUNCTION guard_appointment_referral() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.referral_id IS DISTINCT FROM OLD.referral_id THEN
    RAISE EXCEPTION 'Appointment referral identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_referral_immutable BEFORE UPDATE ON appointments
  FOR EACH ROW EXECUTE FUNCTION guard_appointment_referral();

ALTER TABLE appointment_assistance_grants
  ADD COLUMN referral_id uuid,
  ADD COLUMN referral_version integer,
  ADD CONSTRAINT assistance_referral_matches_patient
    FOREIGN KEY (referral_id, patient_id) REFERENCES referrals(id, patient_id) ON DELETE RESTRICT,
  ADD CONSTRAINT assistance_referral_booking_shape CHECK (
    (purpose = 'BOOK' AND modality = 'REFERRED' AND referral_id IS NOT NULL AND
      referral_version IS NOT NULL AND referral_version > 0)
    OR ((purpose <> 'BOOK' OR modality <> 'REFERRED') AND referral_id IS NULL AND referral_version IS NULL)
  ),
  ADD CONSTRAINT assistance_id_referral_id_key UNIQUE (id, referral_id);
CREATE INDEX assistance_referred_recipient_idx ON appointment_assistance_grants(employee_account_id, expires_at, id)
  WHERE referral_id IS NOT NULL AND consumed_at IS NULL AND revoked_at IS NULL;

CREATE TYPE "ReferralAttemptStatus" AS ENUM ('PENDING','COMMITTED','NOT_COMMITTED');
CREATE TABLE referral_scheduling_attempts (
  id uuid PRIMARY KEY,
  referral_id uuid NOT NULL REFERENCES referrals(id) ON DELETE RESTRICT,
  actor_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  grant_id uuid NOT NULL,
  requested_version integer NOT NULL CHECK (requested_version > 0),
  key_digest varchar(64) NOT NULL CHECK (key_digest ~ '^[a-f0-9]{64}$'),
  intent_digest varchar(64) NOT NULL CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
  status "ReferralAttemptStatus" NOT NULL DEFAULT 'PENDING',
  opened_at timestamptz NOT NULL,
  resolved_at timestamptz,
  appointment_id uuid UNIQUE,
  UNIQUE (actor_account_id, key_digest),
  FOREIGN KEY (grant_id, referral_id) REFERENCES appointment_assistance_grants(id, referral_id) ON DELETE RESTRICT,
  FOREIGN KEY (appointment_id, referral_id) REFERENCES appointments(id, referral_id) ON DELETE RESTRICT,
  CHECK ((status = 'PENDING') = (resolved_at IS NULL)),
  CHECK ((status = 'COMMITTED') = (appointment_id IS NOT NULL)),
  CHECK (resolved_at IS NULL OR resolved_at >= opened_at)
);
CREATE UNIQUE INDEX referral_pending_attempt_key ON referral_scheduling_attempts(referral_id) WHERE status = 'PENDING';
CREATE INDEX referral_scheduling_attempts_referral_idx ON referral_scheduling_attempts(referral_id);

CREATE FUNCTION guard_referral_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Attempt evidence must be retained' USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'PENDING' THEN
      RAISE EXCEPTION 'New attempt must be pending' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status <> 'PENDING' OR NEW.status = 'PENDING' OR
      (to_jsonb(OLD) - ARRAY['status','resolved_at','appointment_id']) IS DISTINCT FROM
      (to_jsonb(NEW) - ARRAY['status','resolved_at','appointment_id']) THEN
    RAISE EXCEPTION 'Invalid referral attempt transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER referral_attempt_transition BEFORE INSERT OR UPDATE OR DELETE ON referral_scheduling_attempts
  FOR EACH ROW EXECUTE FUNCTION guard_referral_attempt();
