-- SPEC-011: Additive constraints, governance tables, and ADMISION_HRA-exclusive permission.
-- Migrations 0001-0022 remain untouched. Triggers trg_hospital_records_immutable_identity,
-- trg_hospital_records_no_delete, and trg_hospital_record_corrections_append_only remain intact.

BEGIN;

-- 1. Extend SPEC-006 CHECK constraints without weakening synthetic or immutability rules.
ALTER TABLE hospital_records
  DROP CONSTRAINT IF EXISTS hospital_records_manual_hra_synthetic_chk,
  ADD CONSTRAINT hospital_records_managed_source_synthetic_chk
    CHECK (
      data_source NOT IN (
        'MANUAL_HRA'::"HospitalRecordDataSource",
        'DNI_ADAPTER_STUB'::"HospitalRecordDataSource",
        'DNI_ADAPTER_SANDBOX'::"HospitalRecordDataSource",
        'DNI_ADAPTER_API_PERU'::"HospitalRecordDataSource"
      )
      OR (
        is_synthetic = true
        AND synthetic_dni ~ '^9[0-9]{7}$'
        AND hra_history_code ~ '^HRA-SYN-[0-9]{4,}$'
        AND created_by_account_id IS NOT NULL
      )
    );

ALTER TABLE hospital_records
  DROP CONSTRAINT IF EXISTS hospital_records_last_correction_source_chk,
  ADD CONSTRAINT hospital_records_last_correction_source_chk
    CHECK (
      last_correction_source IS NULL
      OR last_correction_source IN (
        'MANUAL_HRA'::"HospitalRecordDataSource",
        'DNI_ADAPTER_STUB'::"HospitalRecordDataSource",
        'DNI_ADAPTER_SANDBOX'::"HospitalRecordDataSource",
        'DNI_ADAPTER_API_PERU'::"HospitalRecordDataSource"
      )
    );

ALTER TABLE hospital_record_scopes
  DROP CONSTRAINT IF EXISTS hospital_record_scopes_action_check,
  ADD CONSTRAINT hospital_record_scopes_action_check
    CHECK (action IN ('create_manual', 'lookup', 'correct', 'dni_adapter_lookup'));

ALTER TABLE hospital_record_corrections
  DROP CONSTRAINT IF EXISTS hospital_record_corrections_data_source_check,
  ADD CONSTRAINT hospital_record_corrections_data_source_check
    CHECK (
      data_source IN (
        'MANUAL_HRA'::"HospitalRecordDataSource",
        'DNI_ADAPTER_STUB'::"HospitalRecordDataSource",
        'DNI_ADAPTER_SANDBOX'::"HospitalRecordDataSource",
        'DNI_ADAPTER_API_PERU'::"HospitalRecordDataSource"
      )
    );

-- 2. Authoritative global daily UTC quota table (OBS-011-10, OBS-011-17).
CREATE TABLE dni_adapter_daily_quota (
  quota_date_utc DATE PRIMARY KEY,
  consumed_count INTEGER NOT NULL DEFAULT 0 CHECK (consumed_count >= 0),
  daily_limit INTEGER NOT NULL CHECK (daily_limit >= 1),
  updated_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  CHECK (consumed_count <= daily_limit)
);

-- 3. Server-validated punctual attestation & server-side invalidation (OBS-011-08, OBS-011-09, OBS-011-15).
-- Stores keyed HMAC fingerprints only; never stores plain DNI, full name, or reusable session token.
CREATE TABLE dni_lookup_attestations (
  attestation_id UUID PRIMARY KEY,
  actor_account_id UUID NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  session_id_hash CHAR(64) NOT NULL,
  establishment_id UUID NOT NULL REFERENCES hra_establishment(id) ON DELETE RESTRICT,
  purpose_code VARCHAR(40) NOT NULL CHECK (
    purpose_code IN (
      'ADMISSION_NEW_RECORD',
      'ADMISSION_RECORD_CORRECTION',
      'ADMISSION_IDENTITY_ASSISTANCE'
    )
  ),
  basis_type VARCHAR(32) NOT NULL CHECK (basis_type = 'SYNTHETIC_EXPLICIT_CONSENT'),
  dni_hash CHAR(64) NOT NULL,
  receipt_jti UUID UNIQUE,
  status VARCHAR(16) NOT NULL CHECK (
    status IN ('PENDING', 'ACTIVE', 'CONSUMED', 'INVALIDATED', 'CLOSED_NO_MATCH')
  ),
  issued_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ(6) NOT NULL CHECK (expires_at > issued_at),
  invalidated_at TIMESTAMPTZ(6)
);

CREATE INDEX idx_dni_attestations_actor_session_open
  ON dni_lookup_attestations (actor_account_id, session_id_hash)
  WHERE status IN ('PENDING', 'ACTIVE');

-- 4. Single-use transactional provenance consumption + authorized idempotent replay (OBS-011-08).
CREATE TABLE dni_provenance_consumptions (
  receipt_jti UUID PRIMARY KEY,
  attestation_id UUID NOT NULL UNIQUE REFERENCES dni_lookup_attestations(attestation_id) ON DELETE RESTRICT,
  actor_account_id UUID NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  idempotency_key VARCHAR(128) NOT NULL,
  target_operation VARCHAR(16) NOT NULL CHECK (target_operation IN ('RF-009', 'RF-013')),
  hospital_record_id UUID NOT NULL REFERENCES hospital_records(id) ON DELETE RESTRICT,
  data_source "HospitalRecordDataSource" NOT NULL,
  observed_at TIMESTAMPTZ(6) NOT NULL,
  consumed_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);

-- 5. Register hospital_record:dni_adapter_lookup exclusively on ADMISION_HRA (never ADMIN_SEGURIDAD).
-- Uses deterministic UUID v5-like fixed synthetic UUID so upgrades and clean installs stay idempotent.
INSERT INTO permissions (id, resource, action)
VALUES ('01100000-0000-4000-8000-000000000001'::uuid, 'hospital_record', 'dni_adapter_lookup')
ON CONFLICT (resource, action) DO NOTHING;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM roles r
JOIN permissions p ON p.resource = 'hospital_record' AND p.action = 'dni_adapter_lookup'
WHERE r.code = 'ADMISION_HRA'::"RoleCode"
ON CONFLICT (role_id, permission_id) DO NOTHING;

COMMIT;
