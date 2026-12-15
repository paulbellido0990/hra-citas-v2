-- Allow valid 8-digit Peruvian DNI and clean HRA history codes in deployed live mode
-- while preserving all immutability and append-only audit triggers.
ALTER TABLE hospital_records
  DROP CONSTRAINT IF EXISTS hospital_records_managed_source_synthetic_chk,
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
        AND synthetic_dni ~ '^[0-9]{8}$'
        AND hra_history_code ~ '^HRA-(?:[A-Z0-9]{2,6}-)?[0-9]{4,}$'
        AND created_by_account_id IS NOT NULL
      )
    );
