-- SPEC-012: Additive governance tables for HRA Administrative AI Chatbot.
-- Zero permanent conversation history tables (Q2). Migrations 0001-0024 remain untouched.

CREATE TABLE "chatbot_session_epochs" (
  "session_id" UUID NOT NULL,
  "epoch" BIGINT NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "chatbot_session_epochs_pkey" PRIMARY KEY ("session_id"),
  CONSTRAINT "chatbot_session_epochs_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "chatbot_session_epochs_epoch_check" CHECK ("epoch" >= 1)
);

CREATE TABLE "chatbot_opaque_handles" (
  "handle_token" VARCHAR(24) NOT NULL,
  "actor_account_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "session_epoch" BIGINT NOT NULL,
  "resource_type" "ChatbotHandleResourceType" NOT NULL,
  "resource_id" UUID NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "chatbot_opaque_handles_pkey" PRIMARY KEY ("handle_token"),
  CONSTRAINT "chatbot_opaque_handles_actor_fkey"
    FOREIGN KEY ("actor_account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chatbot_opaque_handles_session_fkey"
    FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "chatbot_opaque_handles_token_check"
    CHECK ("handle_token" ~ '^(slot|appt|ref)_[0-9a-f]{8}$'),
  CONSTRAINT "chatbot_opaque_handles_epoch_check"
    CHECK ("session_epoch" >= 1),
  CONSTRAINT "chatbot_opaque_handles_ttl_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '5 minutes')
);

CREATE INDEX "chatbot_opaque_handles_session_epoch_idx"
  ON "chatbot_opaque_handles" ("session_id", "session_epoch");
CREATE INDEX "chatbot_opaque_handles_expires_at_idx"
  ON "chatbot_opaque_handles" ("expires_at");

CREATE TABLE "chatbot_action_drafts" (
  "id" UUID NOT NULL,
  "actor_account_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "session_epoch" BIGINT NOT NULL,
  "operation_type" "ChatbotDraftOperation" NOT NULL,
  "params_json" JSONB,
  "params_sha256" CHAR(64) NOT NULL,
  "summary_sha256" CHAR(64) NOT NULL,
  "status" "ChatbotDraftStatus" NOT NULL DEFAULT 'PENDING',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "invalidated_at" TIMESTAMPTZ(6),
  "idempotency_key" VARCHAR(128),
  "resulting_appointment_id" UUID,
  CONSTRAINT "chatbot_action_drafts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chatbot_action_drafts_actor_fkey"
    FOREIGN KEY ("actor_account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chatbot_action_drafts_session_fkey"
    FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "chatbot_action_drafts_appointment_fkey"
    FOREIGN KEY ("resulting_appointment_id") REFERENCES "appointments"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "chatbot_action_drafts_epoch_check"
    CHECK ("session_epoch" >= 1),
  CONSTRAINT "chatbot_action_drafts_ttl_check"
    CHECK ("expires_at" > "created_at" AND "expires_at" <= "created_at" + INTERVAL '5 minutes'),
  CONSTRAINT "chatbot_action_drafts_state_invariants_check"
    CHECK (
      ("status" = 'PENDING' AND "params_json" IS NOT NULL AND "consumed_at" IS NULL AND "invalidated_at" IS NULL)
      OR ("status" = 'CONSUMED' AND "params_json" IS NULL AND "consumed_at" IS NOT NULL AND "idempotency_key" IS NOT NULL AND "resulting_appointment_id" IS NOT NULL)
      OR ("status" = 'INVALIDATED' AND "params_json" IS NULL AND "invalidated_at" IS NOT NULL)
      OR ("status" = 'EXPIRED' AND "params_json" IS NULL)
    )
);

CREATE INDEX "chatbot_action_drafts_session_status_idx"
  ON "chatbot_action_drafts" ("session_id", "session_epoch", "status");
CREATE INDEX "chatbot_action_drafts_expires_at_idx"
  ON "chatbot_action_drafts" ("expires_at");

CREATE TABLE "chatbot_quota_daily" (
  "quota_date_pt" DATE NOT NULL,
  "daily_limit" INTEGER NOT NULL,
  "used_count" INTEGER NOT NULL DEFAULT 0,
  "uncertain_count" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "chatbot_quota_daily_pkey" PRIMARY KEY ("quota_date_pt"),
  CONSTRAINT "chatbot_quota_daily_limit_check" CHECK ("daily_limit" > 0 AND "daily_limit" <= 20),
  CONSTRAINT "chatbot_quota_daily_used_check" CHECK ("used_count" >= 0 AND "used_count" <= "daily_limit"),
  CONSTRAINT "chatbot_quota_daily_uncertain_check" CHECK ("uncertain_count" >= 0)
);

CREATE TABLE "chatbot_quota_dispatch_log" (
  "id" UUID NOT NULL,
  "dispatched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "reserved_tokens" INTEGER NOT NULL,
  "actual_tokens" INTEGER,
  "dispatch_status" "ChatbotDispatchStatus" NOT NULL DEFAULT 'DISPATCH_UNCERTAIN',
  CONSTRAINT "chatbot_quota_dispatch_log_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "chatbot_quota_dispatch_log_reserved_check" CHECK ("reserved_tokens" > 0 AND "reserved_tokens" <= 5120),
  CONSTRAINT "chatbot_quota_dispatch_log_actual_check" CHECK ("actual_tokens" IS NULL OR "actual_tokens" >= 0)
);

CREATE INDEX "chatbot_quota_dispatch_log_dispatched_at_idx"
  ON "chatbot_quota_dispatch_log" ("dispatched_at" DESC);

CREATE TABLE "chatbot_concurrency_leases" (
  "slot_no" SMALLINT NOT NULL,
  "state" "ChatbotLeaseState" NOT NULL DEFAULT 'AVAILABLE',
  "lease_id" UUID,
  "holder_replica" VARCHAR(64),
  "acquired_at" TIMESTAMPTZ(6),
  "deadline_at" TIMESTAMPTZ(6),
  "last_dispatch_status" "ChatbotDispatchStatus",
  "quarantine_until" TIMESTAMPTZ(6),
  CONSTRAINT "chatbot_concurrency_leases_pkey" PRIMARY KEY ("slot_no"),
  CONSTRAINT "chatbot_concurrency_leases_slot_check" CHECK ("slot_no" IN (1, 2))
);

INSERT INTO "chatbot_concurrency_leases" ("slot_no", "state")
VALUES (1, 'AVAILABLE'), (2, 'AVAILABLE')
ON CONFLICT ("slot_no") DO NOTHING;

CREATE TABLE "chatbot_intent_metrics" (
  "metric_date_utc" DATE NOT NULL,
  "intent_code" "ChatbotIntentCode" NOT NULL,
  "operational_mode" "ChatbotOperationalMode" NOT NULL,
  "outcome_code" "ChatbotOutcomeCode" NOT NULL,
  "usage_estimated" BOOLEAN NOT NULL DEFAULT false,
  "request_count" INTEGER NOT NULL DEFAULT 0,
  "tool_call_count" INTEGER NOT NULL DEFAULT 0,
  "total_latency_ms" BIGINT NOT NULL DEFAULT 0,
  "prompt_tokens" BIGINT NOT NULL DEFAULT 0,
  "output_tokens" BIGINT NOT NULL DEFAULT 0,
  "thoughts_tokens" BIGINT NOT NULL DEFAULT 0,
  CONSTRAINT "chatbot_intent_metrics_pkey" PRIMARY KEY (
    "metric_date_utc",
    "intent_code",
    "operational_mode",
    "outcome_code",
    "usage_estimated"
  ),
  CONSTRAINT "chatbot_intent_metrics_request_count_check" CHECK ("request_count" >= 0),
  CONSTRAINT "chatbot_intent_metrics_tool_call_count_check" CHECK ("tool_call_count" >= 0),
  CONSTRAINT "chatbot_intent_metrics_total_latency_ms_check" CHECK ("total_latency_ms" >= 0),
  CONSTRAINT "chatbot_intent_metrics_prompt_tokens_check" CHECK ("prompt_tokens" >= 0),
  CONSTRAINT "chatbot_intent_metrics_output_tokens_check" CHECK ("output_tokens" >= 0),
  CONSTRAINT "chatbot_intent_metrics_thoughts_tokens_check" CHECK ("thoughts_tokens" >= 0)
);
