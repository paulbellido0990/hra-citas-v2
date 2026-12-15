-- Existing uncertain leases remain quarantined; absent evidence cannot authorize release.
ALTER TABLE chatbot_quota_daily
  ADD COLUMN rpm_limit integer CHECK (rpm_limit > 0),
  ADD COLUMN tpm_limit integer CHECK (tpm_limit > 0),
  ADD COLUMN concurrency_limit integer CHECK (concurrency_limit BETWEEN 1 AND 2);
ALTER TABLE chatbot_quota_dispatch_log
  ADD COLUMN lease_id uuid,
  ADD COLUMN quota_date_pt date REFERENCES chatbot_quota_daily(quota_date_pt);
CREATE UNIQUE INDEX chatbot_quota_dispatch_log_lease_idx ON chatbot_quota_dispatch_log(lease_id);
