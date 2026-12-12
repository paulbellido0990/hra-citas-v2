-- Reservation evidence is separate from any actual dispatch timestamp.
ALTER TABLE chatbot_quota_dispatch_log
  ADD COLUMN reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN authorized_until timestamptz;
UPDATE chatbot_quota_dispatch_log SET reserved_at=dispatched_at, authorized_until=dispatched_at + INTERVAL '12 seconds';
ALTER TABLE chatbot_quota_dispatch_log ALTER COLUMN dispatched_at DROP NOT NULL;
ALTER TABLE chatbot_quota_dispatch_log ALTER COLUMN dispatched_at DROP DEFAULT;
ALTER TABLE chatbot_quota_dispatch_log ADD CONSTRAINT chatbot_dispatch_authorization_bound CHECK (authorized_until IS NULL OR (authorized_until >= reserved_at AND authorized_until <= reserved_at + INTERVAL '12 seconds'));
CREATE INDEX chatbot_quota_authorized_until_idx ON chatbot_quota_dispatch_log(authorized_until);
