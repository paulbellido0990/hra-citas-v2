CREATE TYPE "ReferralState" AS ENUM ('RECEIVED','IN_REVIEW','OBSERVED','ACCEPTED','REJECTED','CLOSED');

CREATE TABLE referral_origins (
  id uuid PRIMARY KEY,
  code varchar(40) NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9][A-Z0-9-]{0,39}$'),
  label varchar(120) NOT NULL CHECK (btrim(label) <> '')
);

CREATE TABLE referrals (
  id uuid PRIMARY KEY,
  origin_id uuid NOT NULL REFERENCES referral_origins(id) ON DELETE RESTRICT,
  folio varchar(40) NOT NULL CHECK (folio ~ '^[A-Z0-9][A-Z0-9-]{0,39}$'),
  establishment_id uuid NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  patient_id uuid NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
  origin_label_at_receipt varchar(120) NOT NULL CHECK (btrim(origin_label_at_receipt) <> ''),
  received_at timestamptz NOT NULL,
  state "ReferralState" NOT NULL DEFAULT 'RECEIVED',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  current_revision_id uuid NOT NULL,
  identity_error boolean NOT NULL DEFAULT false,
  UNIQUE (origin_id, folio),
  UNIQUE (id, patient_id),
  UNIQUE (id, current_revision_id)
);
CREATE INDEX referrals_work_order_idx ON referrals (establishment_id, received_at DESC, id DESC);
CREATE INDEX referrals_work_state_idx ON referrals (establishment_id, state, received_at DESC, id DESC);
CREATE INDEX referrals_work_origin_idx ON referrals (establishment_id, origin_id, received_at DESC, id DESC);
CREATE INDEX referrals_own_order_idx ON referrals (patient_id, establishment_id, received_at DESC, id DESC);

CREATE TABLE referral_revisions (
  id uuid PRIMARY KEY,
  referral_id uuid NOT NULL REFERENCES referrals(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK (ordinal > 0),
  recorded_by uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL,
  issue_date date NOT NULL,
  requested_specialty_id uuid NOT NULL REFERENCES specialties(id) ON DELETE RESTRICT,
  source_ref varchar(64) NOT NULL CHECK (source_ref ~ '^[A-Z0-9][A-Z0-9-]{0,63}$'),
  source_received_at timestamptz NOT NULL,
  correction_reason varchar(48),
  UNIQUE (referral_id, ordinal),
  UNIQUE (referral_id, id),
  CHECK ((ordinal = 1 AND correction_reason IS NULL) OR
         (ordinal > 1 AND correction_reason IS NOT NULL AND correction_reason ~ '^[A-Z][A-Z0-9_]{0,47}$'))
);
ALTER TABLE referrals ADD CONSTRAINT referrals_current_revision_fk
  FOREIGN KEY (id, current_revision_id) REFERENCES referral_revisions(referral_id, id)
  ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE referral_events (
  id uuid PRIMARY KEY,
  referral_id uuid NOT NULL REFERENCES referrals(id) ON DELETE RESTRICT,
  sequence integer NOT NULL CHECK (sequence > 0),
  revision_id uuid NOT NULL,
  actor_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  from_state "ReferralState",
  to_state "ReferralState" NOT NULL,
  action varchar(24) NOT NULL,
  reason_code varchar(48) CHECK (reason_code ~ '^[A-Z][A-Z0-9_]{0,47}$'),
  occurred_at timestamptz NOT NULL,
  correlation_id uuid NOT NULL,
  UNIQUE (referral_id, sequence),
  FOREIGN KEY (referral_id, revision_id) REFERENCES referral_revisions(referral_id, id) ON DELETE RESTRICT,
  CHECK (
    (action = 'RECEIVE' AND from_state IS NULL AND to_state = 'RECEIVED' AND sequence = 1) OR
    (from_state IS NOT NULL AND sequence > 1 AND (
      (action = 'START_REVIEW' AND from_state = 'RECEIVED' AND to_state = 'IN_REVIEW') OR
      (action = 'OBSERVE' AND from_state = 'IN_REVIEW' AND to_state = 'OBSERVED' AND reason_code IS NOT NULL) OR
      (action = 'CORRECT' AND from_state = 'OBSERVED' AND to_state = 'OBSERVED' AND reason_code IS NOT NULL) OR
      (action = 'RESUBMIT' AND from_state = 'OBSERVED' AND to_state = 'IN_REVIEW') OR
      (action = 'ACCEPT' AND from_state = 'IN_REVIEW' AND to_state = 'ACCEPTED' AND reason_code IS NOT NULL) OR
      (action = 'REJECT' AND from_state = 'IN_REVIEW' AND to_state = 'REJECTED' AND reason_code IS NOT NULL) OR
      (action IN ('SCHEDULE','RECORD_RETURN') AND from_state = 'ACCEPTED' AND to_state = 'ACCEPTED') OR
      (action = 'CLOSE' AND from_state = 'ACCEPTED' AND to_state = 'CLOSED' AND reason_code IS NOT NULL)
    ))
  )
);

CREATE TABLE referral_scopes (
  account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  establishment_id uuid NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  action varchar(32) NOT NULL CHECK (action IN (
    'read_work','receive','start_review','observe','correct','resubmit','decide','schedule','record_return','close'
  )),
  revoked_at timestamptz,
  PRIMARY KEY (account_id, establishment_id, action)
);

CREATE TABLE referral_receipts (
  actor_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  operation varchar(48) NOT NULL CHECK (operation ~ '^[A-Za-z][A-Za-z0-9_]{0,47}$'),
  key_digest varchar(64) NOT NULL CHECK (key_digest ~ '^[a-f0-9]{64}$'),
  intent_digest varchar(64) NOT NULL CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
  target_id uuid NOT NULL REFERENCES referrals(id) ON DELETE RESTRICT,
  result_status smallint NOT NULL CHECK (result_status BETWEEN 200 AND 299),
  result_projection jsonb NOT NULL CHECK (jsonb_typeof(result_projection) = 'object'),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (actor_account_id, operation, key_digest)
);

CREATE FUNCTION guard_referral_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'referral history is permanent' USING ERRCODE = '23514';
  ELSIF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'RECEIVED' OR NEW.version <> 1 OR NEW.identity_error THEN
      RAISE EXCEPTION 'invalid initial referral state' USING ERRCODE = '23514';
    END IF;
    PERFORM 1 FROM hospital_records WHERE id = NEW.patient_id AND is_synthetic FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'referral requires a synthetic hospital record' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF ROW(OLD.id, OLD.origin_id, OLD.folio, OLD.establishment_id, OLD.patient_id,
           OLD.origin_label_at_receipt, OLD.received_at) IS DISTINCT FROM
       ROW(NEW.id, NEW.origin_id, NEW.folio, NEW.establishment_id, NEW.patient_id,
           NEW.origin_label_at_receipt, NEW.received_at)
       OR NEW.version <> OLD.version + 1
       OR OLD.state IN ('REJECTED','CLOSED')
       OR (OLD.identity_error AND NOT NEW.identity_error) THEN
      RAISE EXCEPTION 'invalid referral alteration' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER referrals_identity_guard BEFORE INSERT OR UPDATE OR DELETE ON referrals
  FOR EACH ROW EXECUTE FUNCTION guard_referral_identity();

CREATE FUNCTION reject_referral_evidence_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'referral evidence is immutable' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER referral_revision_immutable BEFORE UPDATE OR DELETE ON referral_revisions
  FOR EACH ROW EXECUTE FUNCTION reject_referral_evidence_mutation();
CREATE TRIGGER referral_event_immutable BEFORE UPDATE OR DELETE ON referral_events
  FOR EACH ROW EXECUTE FUNCTION reject_referral_evidence_mutation();
CREATE TRIGGER referral_receipt_immutable BEFORE UPDATE OR DELETE ON referral_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_referral_evidence_mutation();

CREATE FUNCTION check_referral_initial_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM referral_revisions revision
    JOIN referral_events event ON event.referral_id = revision.referral_id
      AND event.revision_id = revision.id AND event.sequence = 1 AND event.action = 'RECEIVE'
    WHERE revision.referral_id = NEW.id AND revision.id = NEW.current_revision_id
      AND revision.ordinal = 1 AND event.actor_account_id = revision.recorded_by
  ) THEN
    RAISE EXCEPTION 'referral lacks initial evidence' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER referral_initial_evidence AFTER INSERT ON referrals
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_referral_initial_evidence();
