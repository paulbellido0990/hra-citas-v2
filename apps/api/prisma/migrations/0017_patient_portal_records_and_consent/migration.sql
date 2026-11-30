BEGIN;

CREATE TYPE "HospitalRecordDataSource" AS ENUM (
  'MANUAL_HRA',
  'DEMO_SEED',
  'LEGACY_PRE_SPEC006'
);

CREATE TYPE "HospitalRecordCorrectionReason" AS ENUM (
  'NAME_TYPO_CORRECTION',
  'SIS_COVERAGE_VERIFICATION_UPDATE',
  'ADMINISTRATIVE_DATA_CORRECTION'
);

CREATE TYPE "SisCoverageDisplayStatus" AS ENUM (
  'SIS_SIMULATED_ELIGIBLE',
  'SIS_UNVERIFIED',
  'SIS_SIMULATED_INELIGIBLE'
);

ALTER TABLE hospital_records
  ADD COLUMN data_source "HospitalRecordDataSource" NOT NULL DEFAULT 'LEGACY_PRE_SPEC006',
  ADD COLUMN data_recorded_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN created_by_account_id UUID REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN last_correction_source "HospitalRecordDataSource",
  ADD COLUMN last_corrected_at TIMESTAMPTZ(6),
  ADD COLUMN updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- Exact-pair backfill: only the three official deterministic seed pairs become DEMO_SEED.
UPDATE hospital_records
SET data_source = CASE
      WHEN (synthetic_dni, hra_history_code) IN (
        ('90000001', 'HRA-SYN-0001'),
        ('90000002', 'HRA-SYN-0002'),
        ('90000003', 'HRA-SYN-0003')
      ) THEN 'DEMO_SEED'::"HospitalRecordDataSource"
      ELSE 'LEGACY_PRE_SPEC006'::"HospitalRecordDataSource"
    END,
    data_recorded_at = created_at,
    updated_at = created_at;

ALTER TABLE hospital_records
  ADD CONSTRAINT hospital_records_full_name_length_chk
    CHECK (btrim(full_name) <> '' AND char_length(btrim(full_name)) BETWEEN 3 AND 160),
  ADD CONSTRAINT hospital_records_non_empty_ids_chk
    CHECK (btrim(synthetic_dni) <> '' AND btrim(hra_history_code) <> ''),
  ADD CONSTRAINT hospital_records_manual_hra_synthetic_chk
    CHECK (
      data_source <> 'MANUAL_HRA'::"HospitalRecordDataSource"
      OR (
        is_synthetic = true
        AND synthetic_dni ~ '^9[0-9]{7}$'
        AND hra_history_code ~ '^HRA-SYN-[0-9]{4,}$'
        AND created_by_account_id IS NOT NULL
      )
    ),
  ADD CONSTRAINT hospital_records_last_correction_source_chk
    CHECK (
      last_correction_source IS NULL
      OR last_correction_source = 'MANUAL_HRA'::"HospitalRecordDataSource"
    ),
  ADD CONSTRAINT hospital_records_last_correction_pair_chk
    CHECK (
      (last_correction_source IS NULL AND last_corrected_at IS NULL)
      OR (last_correction_source IS NOT NULL AND last_corrected_at IS NOT NULL)
    ),
  ADD CONSTRAINT hospital_records_version_chk
    CHECK (version >= 1);

CREATE OR REPLACE FUNCTION enforce_hospital_records_immutable_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.synthetic_dni IS DISTINCT FROM OLD.synthetic_dni
    OR NEW.hra_history_code IS DISTINCT FROM OLD.hra_history_code
    OR NEW.is_synthetic IS DISTINCT FROM OLD.is_synthetic
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.data_source IS DISTINCT FROM OLD.data_source
    OR NEW.data_recorded_at IS DISTINCT FROM OLD.data_recorded_at
    OR NEW.created_by_account_id IS DISTINCT FROM OLD.created_by_account_id
    OR NEW.version < OLD.version
  THEN
    RAISE EXCEPTION 'hospital_records immutable identity or version violation'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_hospital_records_immutable_identity
  BEFORE UPDATE ON hospital_records
  FOR EACH ROW
  EXECUTE FUNCTION enforce_hospital_records_immutable_identity();

CREATE OR REPLACE FUNCTION prevent_hospital_records_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'hospital_records cannot be physically deleted'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER trg_hospital_records_no_delete
  BEFORE DELETE ON hospital_records
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hospital_records_delete();

CREATE TABLE hospital_record_scopes (
  account_id UUID NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  establishment_id UUID NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  action VARCHAR(32) NOT NULL CHECK (action IN ('create_manual', 'lookup', 'correct')),
  revoked_at TIMESTAMPTZ(6),
  PRIMARY KEY (account_id, establishment_id, action)
);

CREATE TABLE hospital_record_corrections (
  id UUID PRIMARY KEY,
  hospital_record_id UUID NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  actor_account_id UUID NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  reason_code "HospitalRecordCorrectionReason" NOT NULL,
  changed_fields TEXT[] NOT NULL CHECK (
    cardinality(changed_fields) >= 1
    AND changed_fields <@ ARRAY['fullName', 'sisCoverageStatus']::text[]
  ),
  previous_full_name VARCHAR(160),
  new_full_name VARCHAR(160),
  sis_status_before "SisCoverageDisplayStatus",
  sis_status_after "SisCoverageDisplayStatus",
  data_source "HospitalRecordDataSource" NOT NULL CHECK (data_source = 'MANUAL_HRA'::"HospitalRecordDataSource"),
  occurred_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  correlation_id UUID NOT NULL,
  UNIQUE (hospital_record_id, sequence)
);

CREATE INDEX idx_hospital_record_corrections_record_seq
  ON hospital_record_corrections (hospital_record_id, sequence DESC);

CREATE OR REPLACE FUNCTION prevent_hospital_record_corrections_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'hospital_record_corrections is append-only'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER trg_hospital_record_corrections_append_only
  BEFORE UPDATE OR DELETE ON hospital_record_corrections
  FOR EACH ROW
  EXECUTE FUNCTION prevent_hospital_record_corrections_mutation();

CREATE TABLE patient_notification_consents (
  account_id UUID PRIMARY KEY REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  granted BOOLEAN NOT NULL DEFAULT false,
  consent_version VARCHAR(32) NOT NULL CHECK (consent_version = 'optin-v1'),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  granted_at TIMESTAMPTZ(6),
  revoked_at TIMESTAMPTZ(6),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (granted = true AND granted_at IS NOT NULL)
    OR (granted = false AND (revoked_at IS NOT NULL OR granted_at IS NULL))
  )
);

CREATE OR REPLACE FUNCTION prevent_patient_notification_consents_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'patient_notification_consents cannot be physically deleted'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER trg_patient_notification_consents_no_delete
  BEFORE DELETE ON patient_notification_consents
  FOR EACH ROW
  EXECUTE FUNCTION prevent_patient_notification_consents_delete();

CREATE TABLE patient_notification_consent_events (
  id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  granted BOOLEAN NOT NULL,
  consent_version VARCHAR(32) NOT NULL CHECK (consent_version = 'optin-v1'),
  channel VARCHAR(32) NOT NULL DEFAULT 'VERIFIED_ACCOUNT_EMAIL' CHECK (channel = 'VERIFIED_ACCOUNT_EMAIL'),
  occurred_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  correlation_id UUID NOT NULL,
  UNIQUE (account_id, sequence)
);

CREATE INDEX idx_patient_notification_consent_events_account_seq
  ON patient_notification_consent_events (account_id, sequence DESC);

CREATE OR REPLACE FUNCTION prevent_patient_notification_consent_events_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'patient_notification_consent_events is append-only'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER trg_patient_notification_consent_events_append_only
  BEFORE UPDATE OR DELETE ON patient_notification_consent_events
  FOR EACH ROW
  EXECUTE FUNCTION prevent_patient_notification_consent_events_mutation();

COMMIT;
