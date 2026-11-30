CREATE TABLE referral_returns (
  id uuid PRIMARY KEY,
  referral_id uuid NOT NULL UNIQUE REFERENCES referrals(id) ON DELETE RESTRICT,
  appointment_id uuid NOT NULL,
  outcome "AppointmentState" NOT NULL CHECK (outcome IN ('ATTENDED','NO_SHOW')),
  recorded_by uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL,
  FOREIGN KEY (appointment_id, referral_id) REFERENCES appointments(id, referral_id) ON DELETE RESTRICT
);

CREATE TRIGGER referral_return_immutable BEFORE UPDATE OR DELETE ON referral_returns
  FOR EACH ROW EXECUTE FUNCTION reject_referral_evidence_mutation();

CREATE FUNCTION check_referral_return() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
      SELECT 1 FROM appointments appointment
      JOIN appointment_events event ON event.appointment_id = appointment.id
        AND event.kind::text = NEW.outcome::text
      WHERE appointment.id = NEW.appointment_id AND appointment.referral_id = NEW.referral_id
        AND appointment.state = NEW.outcome
    ) OR NOT EXISTS (
      SELECT 1 FROM referrals
      WHERE id = NEW.referral_id AND state = 'ACCEPTED' FOR UPDATE
    ) OR EXISTS (
      SELECT 1 FROM referral_scheduling_attempts WHERE referral_id = NEW.referral_id AND status = 'PENDING'
    ) THEN
    RAISE EXCEPTION 'Return requires a verified final appointment result' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER referral_return_integrity BEFORE INSERT ON referral_returns
  FOR EACH ROW EXECUTE FUNCTION check_referral_return();

CREATE FUNCTION require_referral_return_before_close() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'CLOSED' AND (
      OLD.state <> 'ACCEPTED'
      OR NOT EXISTS (SELECT 1 FROM referral_returns WHERE referral_id = NEW.id AND xmin <> pg_current_xact_id()::xid)
      OR EXISTS (SELECT 1 FROM referral_scheduling_attempts WHERE referral_id = NEW.id AND status = 'PENDING')
    ) THEN
    RAISE EXCEPTION 'Closure requires a prior return and no pending scheduling attempt' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER referral_close_integrity BEFORE UPDATE ON referrals
  FOR EACH ROW EXECUTE FUNCTION require_referral_return_before_close();

CREATE FUNCTION require_referral_return_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM referral_events WHERE referral_id = NEW.referral_id
      AND action = 'RECORD_RETURN' AND actor_account_id = NEW.recorded_by
      AND occurred_at = NEW.recorded_at
  ) THEN
    RAISE EXCEPTION 'Return requires immutable referral history' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER referral_return_event_guard AFTER INSERT ON referral_returns
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_referral_return_event();

CREATE FUNCTION require_referral_closure_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM referral_events WHERE referral_id = NEW.id
      AND sequence = NEW.version AND revision_id = NEW.current_revision_id
      AND action = 'CLOSE' AND reason_code = 'ADMINISTRATIVE_FOLLOWUP_COMPLETED'
  ) THEN
    RAISE EXCEPTION 'Closure requires immutable referral history' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER referral_close_event_guard AFTER UPDATE ON referrals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state = 'CLOSED')
  EXECUTE FUNCTION require_referral_closure_event();
