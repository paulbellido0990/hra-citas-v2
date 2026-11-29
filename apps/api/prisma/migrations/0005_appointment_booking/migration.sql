BEGIN;

CREATE TYPE "AppointmentState" AS ENUM ('CONFIRMED', 'CANCELLED', 'ATTENDED', 'NO_SHOW');
CREATE TYPE "AppointmentModality" AS ENUM ('SIS', 'PARTICULAR');
CREATE TYPE "AppointmentChannel" AS ENUM ('OWN', 'ASSISTED');
CREATE TYPE "AppointmentEventKind" AS ENUM (
    'CONFIRMED', 'CANCELLED', 'RESCHEDULED', 'ATTENDED', 'NO_SHOW', 'IMPACT_OPENED', 'IMPACT_RESOLVED'
);
CREATE TYPE "AppointmentReason" AS ENUM (
    'PATIENT_REQUEST', 'SCHEDULE_IMPACT', 'ATTENDANCE_CONFIRMED', 'ABSENCE_CONFIRMED', 'OTHER_ADMINISTRATIVE'
);

CREATE TABLE appointments (
    id uuid PRIMARY KEY,
    patient_id uuid NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
    state "AppointmentState" NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    modality "AppointmentModality" NOT NULL,
    channel "AppointmentChannel" NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    demo_terms_accepted boolean,
    UNIQUE (id, patient_id),
    CHECK (
        (modality = 'SIS' AND demo_terms_accepted IS NULL) OR
        (modality = 'PARTICULAR' AND demo_terms_accepted IS TRUE)
    )
);
CREATE INDEX appointment_patient_history ON appointments (patient_id, created_at DESC, id DESC);

ALTER TABLE availability_slots ADD CONSTRAINT availability_slots_appointment_source_key
    UNIQUE (id, specialty_id, starts_at, ends_at);

CREATE TABLE appointment_assignments (
    id uuid PRIMARY KEY,
    appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
    slot_id uuid NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal > 0),
    specialty_id uuid NOT NULL,
    local_date date NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (appointment_id, ordinal),
    UNIQUE (appointment_id, id),
    UNIQUE (appointment_id, id, slot_id, specialty_id, local_date, starts_at, ends_at),
    FOREIGN KEY (slot_id, specialty_id, starts_at, ends_at)
        REFERENCES availability_slots(id, specialty_id, starts_at, ends_at) ON DELETE RESTRICT,
    CHECK (ends_at > starts_at AND local_date = (starts_at AT TIME ZONE 'America/Lima')::date)
);

CREATE TABLE appointment_occupancies (
    appointment_id uuid PRIMARY KEY,
    assignment_id uuid NOT NULL UNIQUE,
    slot_id uuid NOT NULL CONSTRAINT appointment_slot_taken UNIQUE,
    patient_id uuid NOT NULL,
    specialty_id uuid NOT NULL,
    local_date date NOT NULL,
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    CONSTRAINT appointment_same_specialty_day UNIQUE (patient_id, specialty_id, local_date),
    CONSTRAINT appointment_patient_overlap EXCLUDE USING gist
        (patient_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&),
    FOREIGN KEY (appointment_id, patient_id) REFERENCES appointments(id, patient_id) ON DELETE RESTRICT,
    FOREIGN KEY (appointment_id, assignment_id, slot_id, specialty_id, local_date, starts_at, ends_at)
        REFERENCES appointment_assignments(appointment_id, id, slot_id, specialty_id, local_date, starts_at, ends_at)
        ON DELETE RESTRICT
);

CREATE TABLE appointment_tickets (
    id uuid PRIMARY KEY,
    assignment_id uuid NOT NULL UNIQUE REFERENCES appointment_assignments(id) ON DELETE RESTRICT,
    establishment_name text NOT NULL CHECK (length(btrim(establishment_name)) > 0),
    specialty_name text NOT NULL CHECK (length(btrim(specialty_name)) > 0),
    issued_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE appointment_events (
    id uuid PRIMARY KEY,
    appointment_id uuid NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
    kind "AppointmentEventKind" NOT NULL,
    from_assignment_id uuid,
    to_assignment_id uuid,
    actor_account_id uuid REFERENCES digital_accounts(id) ON DELETE RESTRICT,
    reason_code "AppointmentReason",
    recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    correlation_id uuid NOT NULL CHECK (substr(correlation_id::text, 15, 1) = '4'
        AND substr(correlation_id::text, 20, 1) IN ('8', '9', 'a', 'b')),
    FOREIGN KEY (appointment_id, from_assignment_id)
        REFERENCES appointment_assignments(appointment_id, id) ON DELETE RESTRICT,
    FOREIGN KEY (appointment_id, to_assignment_id)
        REFERENCES appointment_assignments(appointment_id, id) ON DELETE RESTRICT,
    CHECK ((kind = 'CONFIRMED') = (from_assignment_id IS NULL)),
    CHECK ((kind IN ('CONFIRMED', 'RESCHEDULED')) = (to_assignment_id IS NOT NULL)),
    CHECK (kind <> 'RESCHEDULED' OR from_assignment_id <> to_assignment_id),
    CHECK (kind = 'IMPACT_OPENED' OR actor_account_id IS NOT NULL),
    CHECK (kind IN ('CONFIRMED', 'CANCELLED') OR reason_code IS NOT NULL)
);
CREATE INDEX appointment_events_history ON appointment_events (appointment_id, recorded_at, id);

CREATE TABLE appointment_receipts (
    actor_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
    operation text NOT NULL CHECK (length(operation) BETWEEN 1 AND 64),
    key_digest text NOT NULL CHECK (key_digest ~ '^[a-f0-9]{64}$'),
    intent_digest text NOT NULL CHECK (intent_digest ~ '^[a-f0-9]{64}$'),
    result_status integer NOT NULL CHECK (result_status IN (200, 201, 204)),
    result_projection jsonb,
    recorded_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (actor_account_id, operation, key_digest),
    CHECK (result_status = 204 AND result_projection IS NULL
        OR result_status IN (200, 201) AND result_projection IS NOT NULL
            AND jsonb_typeof(result_projection) = 'object')
);

CREATE FUNCTION guard_appointment_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'CONFIRMED' OR NEW.version <> 1 THEN
            RAISE EXCEPTION 'Invalid initial appointment state' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'Appointment identity must be retained' USING ERRCODE = '23514';
    END IF;
    IF ROW(NEW.id, NEW.patient_id, NEW.modality, NEW.channel, NEW.created_at, NEW.demo_terms_accepted)
        IS DISTINCT FROM
       ROW(OLD.id, OLD.patient_id, OLD.modality, OLD.channel, OLD.created_at, OLD.demo_terms_accepted)
       OR OLD.state <> 'CONFIRMED' OR NEW.version <> OLD.version + 1 THEN
        RAISE EXCEPTION 'Invalid appointment transition' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_identity_guard BEFORE INSERT OR UPDATE OR DELETE ON appointments
    FOR EACH ROW EXECUTE FUNCTION guard_appointment_identity();

CREATE FUNCTION reject_appointment_history_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Appointment history is append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER appointment_assignment_immutable BEFORE UPDATE OR DELETE ON appointment_assignments
    FOR EACH ROW EXECUTE FUNCTION reject_appointment_history_mutation();
CREATE TRIGGER appointment_ticket_immutable BEFORE UPDATE OR DELETE ON appointment_tickets
    FOR EACH ROW EXECUTE FUNCTION reject_appointment_history_mutation();
CREATE TRIGGER appointment_event_immutable BEFORE UPDATE OR DELETE ON appointment_events
    FOR EACH ROW EXECUTE FUNCTION reject_appointment_history_mutation();
CREATE TRIGGER appointment_receipt_immutable BEFORE UPDATE OR DELETE ON appointment_receipts
    FOR EACH ROW EXECUTE FUNCTION reject_appointment_history_mutation();

CREATE FUNCTION check_appointment_consistency() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    appointment_key uuid;
    current_state "AppointmentState";
    assigned_id uuid;
BEGIN
    IF TG_TABLE_NAME = 'appointments' THEN
        appointment_key := NEW.id;
    ELSE
        IF TG_TABLE_NAME = 'appointment_occupancies' AND TG_OP = 'UPDATE'
           AND OLD.appointment_id <> NEW.appointment_id THEN
            RAISE EXCEPTION 'Cannot transfer an occupancy between appointments' USING ERRCODE = '23514';
        END IF;
        appointment_key := CASE WHEN TG_OP = 'DELETE' THEN OLD.appointment_id ELSE NEW.appointment_id END;
    END IF;

    SELECT state INTO STRICT current_state FROM appointments WHERE id = appointment_key;
    SELECT assignment_id INTO assigned_id FROM appointment_occupancies WHERE appointment_id = appointment_key;

    IF current_state = 'CONFIRMED' THEN
        IF assigned_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM appointment_tickets WHERE assignment_id = assigned_id
        ) OR assigned_id IS DISTINCT FROM (
            SELECT id FROM appointment_assignments WHERE appointment_id = appointment_key ORDER BY ordinal DESC LIMIT 1
        ) THEN
            RAISE EXCEPTION 'Confirmed appointment requires current occupancy and ticket' USING ERRCODE = '23514';
        END IF;
    ELSIF assigned_id IS NOT NULL THEN
        RAISE EXCEPTION 'Terminal appointment cannot occupy a slot' USING ERRCODE = '23514';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER appointment_consistency
    AFTER INSERT OR UPDATE ON appointments DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_appointment_consistency();
CREATE CONSTRAINT TRIGGER appointment_assignment_consistency
    AFTER INSERT ON appointment_assignments DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_appointment_consistency();
CREATE CONSTRAINT TRIGGER appointment_occupancy_consistency
    AFTER INSERT OR UPDATE OR DELETE ON appointment_occupancies DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_appointment_consistency();

COMMIT;
