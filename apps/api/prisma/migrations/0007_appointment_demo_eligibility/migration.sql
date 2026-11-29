BEGIN;
CREATE TYPE "DemoEligibilityDecision" AS ENUM ('ELIGIBLE', 'INELIGIBLE');

CREATE TABLE appointment_demo_eligibility (
    id uuid PRIMARY KEY,
    patient_id uuid NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
    modality "AppointmentModality" NOT NULL,
    decision "DemoEligibilityDecision" NOT NULL,
    valid_from timestamptz NOT NULL,
    valid_until timestamptz,
    fixture_ref text NOT NULL CHECK (fixture_ref ~ '^[a-zA-Z0-9_-]{1,80}$'),
    CHECK (valid_until IS NULL OR valid_until > valid_from),
    CONSTRAINT appointment_demo_eligibility_period EXCLUDE USING gist
        (patient_id WITH =, modality WITH =, tstzrange(valid_from, valid_until, '[)') WITH &&)
);
COMMIT;
