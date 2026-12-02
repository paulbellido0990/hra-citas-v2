CREATE TYPE "NotificationType" AS ENUM ('CONFIRMATION','RESCHEDULED','IMPACT','CANCELLED','REMINDER');
CREATE TYPE "NotificationState" AS ENUM ('PENDING','PROCESSING','RETRY_WAIT','ACCEPTED','SUPPRESSED','EXPIRED','FAILED_FINAL','UNCERTAIN');
CREATE TYPE "NotificationAttemptStatus" AS ENUM ('PREPARED','ACCEPTED','REJECTED_TRANSIENT','REJECTED_PERMANENT','ABORTED','UNKNOWN');
CREATE TYPE "NotificationStartCertainty" AS ENUM ('CONFIRMED','NOT_STARTED','UNKNOWN');
CREATE TYPE "NotificationAcceptanceCertainty" AS ENUM ('ACCEPTED','NOT_COMMITTED','UNKNOWN');
CREATE TYPE "NotificationReason" AS ENUM ('NONE','CONSENT_INELIGIBLE','ACCOUNT_INELIGIBLE','CONTACT_CHANGED','LINK_CHANGED','EVENT_OBSOLETE','WINDOW_CLOSED','REFERRAL_UNVERIFIED','PREPARED','TRANSIENT_FAILURE','PERMANENT_FAILURE','OUTCOME_UNKNOWN','BUDGET_EXHAUSTED','CAPTURE_ACCEPTED','RECOVERY_REQUESTED');

CREATE TABLE notification_source_snapshots (
  id uuid PRIMARY KEY,
  source_event_id uuid NOT NULL UNIQUE REFERENCES appointment_events(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  establishment_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  kind "NotificationType" NOT NULL CHECK (kind <> 'REMINDER'),
  event_at timestamptz(6) NOT NULL,
  starts_at timestamptz(6) NOT NULL,
  assignment_recorded_at timestamptz(6) NOT NULL,
  impact_effective_at timestamptz(6),
  account_id uuid,
  link_id uuid,
  verified_email text,
  consent_event_id uuid,
  consent_sequence integer,
  consent_version varchar(32),
  consent_revision integer,
  decision text NOT NULL CHECK (decision IN ('ELIGIBLE','INELIGIBLE')),
  reason_code "NotificationReason" NOT NULL,
  referral_id uuid,
  scheduling_attempt_id uuid,
  captured_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  correlation_id uuid NOT NULL,
  payload_digest varchar(64) NOT NULL CHECK (payload_digest ~ '^[a-f0-9]{64}$'),
  CHECK (decision <> 'ELIGIBLE' OR (account_id IS NOT NULL AND link_id IS NOT NULL AND verified_email IS NOT NULL AND consent_event_id IS NOT NULL AND consent_sequence>0 AND consent_version IS NOT NULL AND consent_revision>0)),
  CHECK (verified_email IS NULL OR verified_email ~ '^[^[:space:]@]+@synthetic[.]hra[.]local$')
);
CREATE INDEX notification_source_consume ON notification_source_snapshots(decision,captured_at,id);
CREATE INDEX notification_source_assignment ON notification_source_snapshots(appointment_id,assignment_id);
CREATE INDEX notification_source_account ON notification_source_snapshots(account_id,captured_at);

CREATE TABLE administrative_notifications (
  id uuid PRIMARY KEY,
  source_snapshot_id uuid NOT NULL REFERENCES notification_source_snapshots(id) ON DELETE RESTRICT,
  source_event_id uuid NOT NULL,
  account_id uuid NOT NULL,
  assignment_id uuid NOT NULL,
  type "NotificationType" NOT NULL,
  establishment_id uuid NOT NULL,
  link_id uuid NOT NULL,
  recipient_email text NOT NULL CHECK (recipient_email ~ '^[^[:space:]@]+@synthetic[.]hra[.]local$'),
  consent_event_id uuid NOT NULL,
  consent_revision integer NOT NULL CHECK(consent_revision>0),
  eligible_at timestamptz(6) NOT NULL,
  expires_at timestamptz(6) NOT NULL,
  event_at timestamptz(6) NOT NULL,
  starts_at timestamptz(6) NOT NULL,
  state "NotificationState" NOT NULL DEFAULT 'PENDING',
  version integer NOT NULL DEFAULT 1 CHECK(version>0),
  budget_used integer NOT NULL DEFAULT 0 CHECK(budget_used BETWEEN 0 AND 3),
  next_attempt_at timestamptz(6),
  active_attempt_id uuid,
  reason_code "NotificationReason" NOT NULL DEFAULT 'NONE',
  correlation_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source_event_id,account_id,type,assignment_id)
);
CREATE INDEX notification_work_due ON administrative_notifications(state,next_attempt_at,eligible_at,id) WHERE state IN ('PENDING','RETRY_WAIT');
CREATE INDEX notification_work_scope ON administrative_notifications(establishment_id,state,created_at,id);
CREATE INDEX notification_work_account ON administrative_notifications(account_id,assignment_id);

CREATE TABLE notification_attempts (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL REFERENCES administrative_notifications(id) ON DELETE RESTRICT,
  ordinal integer NOT NULL CHECK(ordinal BETWEEN 1 AND 3),
  resource_xid xid8 NOT NULL UNIQUE,
  resource_lock_key integer NOT NULL,
  nonce uuid NOT NULL,
  prepared_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  prepared_correlation_id uuid NOT NULL,
  status "NotificationAttemptStatus" NOT NULL DEFAULT 'PREPARED',
  start_certainty "NotificationStartCertainty" NOT NULL DEFAULT 'UNKNOWN',
  resource_started_at timestamptz(6),
  acceptance_certainty "NotificationAcceptanceCertainty" NOT NULL DEFAULT 'UNKNOWN',
  observed_failure_at timestamptz(6),
  ack_observed_at timestamptz(6),
  closed_at timestamptz(6),
  reason_code "NotificationReason" NOT NULL DEFAULT 'PREPARED',
  consent_revision_checked integer,
  account_digest_checked varchar(64),
  link_digest_checked varchar(64),
  contact_digest_checked varchar(64),
  UNIQUE(notification_id,ordinal),
  UNIQUE(notification_id,id),
  CHECK ((start_certainty='CONFIRMED') = (resource_started_at IS NOT NULL)),
  CHECK (account_digest_checked IS NULL OR account_digest_checked ~ '^[a-f0-9]{64}$'),
  CHECK (link_digest_checked IS NULL OR link_digest_checked ~ '^[a-f0-9]{64}$'),
  CHECK (contact_digest_checked IS NULL OR contact_digest_checked ~ '^[a-f0-9]{64}$'),
  CHECK (consent_revision_checked IS NULL OR consent_revision_checked>0),
  CHECK (acceptance_certainty<>'ACCEPTED' OR (status='ACCEPTED' AND start_certainty='CONFIRMED' AND account_digest_checked IS NOT NULL AND link_digest_checked IS NOT NULL AND contact_digest_checked IS NOT NULL AND consent_revision_checked IS NOT NULL))
);
CREATE UNIQUE INDEX notification_active_slot ON notification_attempts(notification_id) WHERE closed_at IS NULL;
ALTER TABLE administrative_notifications ADD CONSTRAINT notification_active_attempt_fk FOREIGN KEY(id,active_attempt_id) REFERENCES notification_attempts(notification_id,id) ON DELETE RESTRICT;

CREATE TABLE demo_mail_captures (
  id uuid PRIMARY KEY,
  notification_id uuid NOT NULL UNIQUE REFERENCES administrative_notifications(id) ON DELETE RESTRICT,
  attempt_id uuid NOT NULL UNIQUE,
  envelope_from text NOT NULL CHECK(envelope_from ~ '^[^[:space:]@]+@synthetic[.]hra[.]local$'),
  envelope_to text NOT NULL CHECK(envelope_to ~ '^[^[:space:]@]+@synthetic[.]hra[.]local$'),
  rfc822_bytes bytea NOT NULL,
  mime_sha256 varchar(64) NOT NULL,
  octet_length integer NOT NULL CHECK(octet_length BETWEEN 1 AND 16384),
  message_id text NOT NULL,
  resource_started_at timestamptz(6) NOT NULL,
  written_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  resource_xid xid8 NOT NULL,
  correlation_id uuid NOT NULL,
  template_version varchar(32) NOT NULL,
  FOREIGN KEY(notification_id,attempt_id) REFERENCES notification_attempts(notification_id,id) ON DELETE RESTRICT,
  CHECK (octet_length=octet_length(rfc822_bytes) AND mime_sha256=encode(sha256(rfc822_bytes),'hex'))
);

CREATE TABLE notification_evidence (
  id uuid PRIMARY KEY,
  notification_id uuid REFERENCES administrative_notifications(id) ON DELETE RESTRICT,
  attempt_id uuid REFERENCES notification_attempts(id) ON DELETE RESTRICT,
  action "AuditAction" NOT NULL,
  actor_account_id uuid REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  occurred_at timestamptz(6) NOT NULL DEFAULT clock_timestamp(),
  correlation_id uuid NOT NULL,
  normalized_reason "NotificationReason" NOT NULL,
  previous_state "NotificationState",
  new_state "NotificationState",
  certainty "NotificationAcceptanceCertainty" NOT NULL,
  safe_metadata jsonb NOT NULL DEFAULT '{}',
  CHECK (jsonb_typeof(safe_metadata)='object'),
  CHECK (action<>'NOTIFICATION_PREPARED' OR actor_account_id IS NULL)
);
CREATE INDEX notification_evidence_history ON notification_evidence(notification_id,occurred_at,id);
CREATE TABLE notification_scopes (
  account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  establishment_id uuid NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK(action IN ('read_work','recover')),
  revoked_at timestamptz(6),
  PRIMARY KEY(account_id,establishment_id,action)
);
CREATE INDEX notification_scope_active ON notification_scopes(account_id,establishment_id,action) WHERE revoked_at IS NULL;
CREATE TABLE notification_mechanism_states (
  id smallint PRIMARY KEY DEFAULT 1 CHECK(id=1),
  enabled boolean NOT NULL DEFAULT false,
  activated_from timestamptz(6),
  code_contract_version varchar(32) NOT NULL,
  CHECK(NOT enabled OR activated_from IS NOT NULL)
);

CREATE FUNCTION notification_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Immutable notification evidence' USING ERRCODE='23514'; END;
$$;
CREATE TRIGGER notification_source_immutable BEFORE UPDATE OR DELETE ON notification_source_snapshots FOR EACH ROW EXECUTE FUNCTION notification_append_only();
CREATE TRIGGER notification_mail_immutable BEFORE UPDATE OR DELETE ON demo_mail_captures FOR EACH ROW EXECUTE FUNCTION notification_append_only();
CREATE TRIGGER notification_evidence_immutable BEFORE UPDATE OR DELETE ON notification_evidence FOR EACH ROW EXECUTE FUNCTION notification_append_only();
CREATE TRIGGER notification_attempt_no_delete BEFORE DELETE ON notification_attempts FOR EACH ROW EXECUTE FUNCTION notification_append_only();
CREATE TRIGGER notification_intent_no_delete BEFORE DELETE ON administrative_notifications FOR EACH ROW EXECUTE FUNCTION notification_append_only();

CREATE FUNCTION notification_intent_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM notification_source_snapshots s WHERE s.id=NEW.source_snapshot_id AND s.decision='ELIGIBLE' AND s.source_event_id=NEW.source_event_id AND s.account_id=NEW.account_id AND s.link_id=NEW.link_id AND s.assignment_id=NEW.assignment_id AND s.verified_email=NEW.recipient_email AND s.consent_event_id=NEW.consent_event_id AND s.consent_revision=NEW.consent_revision AND s.event_at=NEW.event_at AND s.starts_at=NEW.starts_at) THEN
      RAISE EXCEPTION 'Notification source mismatch' USING ERRCODE='23514';
    END IF;
  ELSE
    IF NEW.budget_used<OLD.budget_used OR NEW.version<OLD.version OR
      (to_jsonb(NEW)-ARRAY['state','version','budget_used','next_attempt_at','active_attempt_id','reason_code','updated_at']) IS DISTINCT FROM
      (to_jsonb(OLD)-ARRAY['state','version','budget_used','next_attempt_at','active_attempt_id','reason_code','updated_at']) THEN
      RAISE EXCEPTION 'Immutable notification identity or spent budget' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_intent_guard BEFORE INSERT OR UPDATE ON administrative_notifications FOR EACH ROW EXECUTE FUNCTION notification_intent_guard();
CREATE FUNCTION notification_attempt_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id,NEW.notification_id,NEW.ordinal,NEW.resource_xid,NEW.resource_lock_key,NEW.nonce,NEW.prepared_at,NEW.prepared_correlation_id) IS DISTINCT FROM
     (OLD.id,OLD.notification_id,OLD.ordinal,OLD.resource_xid,OLD.resource_lock_key,OLD.nonce,OLD.prepared_at,OLD.prepared_correlation_id) OR
     (OLD.account_digest_checked IS NOT NULL AND NEW.account_digest_checked IS DISTINCT FROM OLD.account_digest_checked) OR
     (OLD.link_digest_checked IS NOT NULL AND NEW.link_digest_checked IS DISTINCT FROM OLD.link_digest_checked) OR
     (OLD.contact_digest_checked IS NOT NULL AND NEW.contact_digest_checked IS DISTINCT FROM OLD.contact_digest_checked) OR
     (OLD.resource_started_at IS NOT NULL AND NEW.resource_started_at IS DISTINCT FROM OLD.resource_started_at) OR
     (OLD.acceptance_certainty='ACCEPTED' AND NEW.acceptance_certainty<>'ACCEPTED') THEN
    RAISE EXCEPTION 'Immutable attempt history' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER notification_attempt_guard BEFORE UPDATE ON notification_attempts FOR EACH ROW EXECUTE FUNCTION notification_attempt_guard();
