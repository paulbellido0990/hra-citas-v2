-- Widen chatbot_quota_daily_limit_check from <= 20 to <= 200 for authorized Gemini Free Tier production use.
ALTER TABLE "chatbot_quota_daily"
  DROP CONSTRAINT IF EXISTS "chatbot_quota_daily_limit_check";

ALTER TABLE "chatbot_quota_daily"
  ADD CONSTRAINT "chatbot_quota_daily_limit_check"
  CHECK ("daily_limit" > 0 AND "daily_limit" <= 200);
