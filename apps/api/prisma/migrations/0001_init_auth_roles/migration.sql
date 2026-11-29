-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED');

-- CreateEnum
CREATE TYPE "MfaStatus" AS ENUM ('NOT_REQUIRED', 'REQUIRED_UNCONFIGURED', 'ENROLLMENT_PENDING', 'ENABLED');

-- CreateEnum
CREATE TYPE "RoleCode" AS ENUM ('PACIENTE', 'ADMISION_HRA', 'ADMIN_SEGURIDAD');

-- CreateEnum
CREATE TYPE "AuthLevel" AS ENUM ('STANDARD', 'MFA_PENDING', 'MFA_VERIFIED');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'LOGGED_OUT', 'EXPIRED', 'REVOKED');

-- CreateEnum
CREATE TYPE "TokenPurpose" AS ENUM ('CONTACT_VERIFICATION', 'PASSWORD_RECOVERY');

-- CreateEnum
CREATE TYPE "AuditAction" AS ENUM (
    'ACCOUNT_REGISTERED',
    'CONTACT_VERIFICATION_SENT',
    'CONTACT_VERIFIED',
    'CONTACT_VERIFICATION_FAILED',
    'LOGIN_SUCCEEDED',
    'LOGIN_FAILED',
    'ABUSE_LIMIT_TRIGGERED',
    'MFA_ENROLLMENT_STARTED',
    'MFA_ENROLLED',
    'MFA_VERIFICATION_SUCCEEDED',
    'MFA_VERIFICATION_FAILED',
    'MFA_RESET_BY_ADMIN',
    'SESSION_LOGGED_OUT',
    'SESSION_EXPIRED',
    'SESSIONS_REVOKED',
    'RECOVERY_REQUESTED',
    'RECOVERY_COMPLETED',
    'RECOVERY_FAILED',
    'AUTHORIZATION_DENIED',
    'ROLE_ASSIGNMENT_UPDATED',
    'ACCOUNT_STATUS_UPDATED',
    'HOSPITAL_RECORD_LINKED',
    'AUDIT_LOG_QUERIED',
    'BOOTSTRAP_ADMIN_CREATED'
);

-- CreateEnum
CREATE TYPE "AuditOutcome" AS ENUM ('SUCCESS', 'DENIED', 'FAILED', 'BLOCKED');

-- CreateTable
CREATE TABLE "digital_accounts" (
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "status" "AccountStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "contact_verified_at" TIMESTAMPTZ(6),
    "mfa_status" "MfaStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "digital_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hospital_records" (
    "id" UUID NOT NULL,
    "synthetic_dni" VARCHAR(16) NOT NULL,
    "hra_history_code" VARCHAR(32) NOT NULL,
    "full_name" VARCHAR(160) NOT NULL,
    "is_synthetic" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hospital_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "account_hospital_links" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "hospital_record_id" UUID NOT NULL,
    "linked_by_account_id" UUID NOT NULL,
    "reason" VARCHAR(255) NOT NULL,
    "linked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_hospital_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" UUID NOT NULL,
    "code" "RoleCode" NOT NULL,
    "description" TEXT NOT NULL,
    "is_privileged" BOOLEAN NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "permissions" (
    "id" UUID NOT NULL,
    "resource" VARCHAR(64) NOT NULL,
    "action" VARCHAR(64) NOT NULL,

    CONSTRAINT "permissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_permissions" (
    "role_id" UUID NOT NULL,
    "permission_id" UUID NOT NULL,

    CONSTRAINT "role_permissions_pkey" PRIMARY KEY ("role_id","permission_id")
);

-- CreateTable
CREATE TABLE "account_roles" (
    "account_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "assigned_by_account_id" UUID,
    "assigned_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "account_roles_pkey" PRIMARY KEY ("account_id","role_id")
);

-- CreateTable
CREATE TABLE "mfa_factors" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "secret_ciphertext" BYTEA NOT NULL,
    "secret_iv" BYTEA NOT NULL,
    "secret_auth_tag" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL DEFAULT 1,
    "last_verified_step" BIGINT,
    "enrolled_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "mfa_factors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "auth_level" "AuthLevel" NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idle_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_reason" VARCHAR(64),
    "ip_address" INET,
    "user_agent" VARCHAR(255),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "one_time_tokens" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "purpose" "TokenPurpose" NOT NULL,
    "token_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),
    "invalidated_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "one_time_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_audit_logs" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlation_id" UUID NOT NULL,
    "actor_account_id" UUID,
    "action" "AuditAction" NOT NULL,
    "target_resource" VARCHAR(64) NOT NULL,
    "target_id" VARCHAR(64),
    "outcome" "AuditOutcome" NOT NULL,
    "reason_code" VARCHAR(64),
    "ip_address" INET,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "security_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limits" (
    "key" VARCHAR(255) NOT NULL,
    "points" INTEGER NOT NULL,
    "expire" BIGINT,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "idempotency_key" VARCHAR(128) NOT NULL,
    "actor_account_id" UUID NOT NULL,
    "operation" VARCHAR(64) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "response_status" SMALLINT NOT NULL,
    "response_body" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("actor_account_id","operation","idempotency_key")
);

-- CreateTable
CREATE TABLE "synthetic_outbox" (
    "id" UUID NOT NULL,
    "recipient_email" VARCHAR(254) NOT NULL,
    "purpose" "TokenPurpose" NOT NULL,
    "subject" VARCHAR(160) NOT NULL,
    "payload" JSONB NOT NULL,
    "correlation_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "synthetic_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "digital_accounts_email_key" ON "digital_accounts"("email");
CREATE UNIQUE INDEX "digital_accounts_email_lower_uq" ON "digital_accounts"(LOWER("email"));

-- CreateIndex
CREATE UNIQUE INDEX "hospital_records_synthetic_dni_key" ON "hospital_records"("synthetic_dni");
CREATE UNIQUE INDEX "hospital_records_hra_history_code_key" ON "hospital_records"("hra_history_code");

-- CreateIndex
CREATE UNIQUE INDEX "account_hospital_links_account_id_key" ON "account_hospital_links"("account_id");
CREATE UNIQUE INDEX "account_hospital_links_hospital_record_id_key" ON "account_hospital_links"("hospital_record_id");

-- CreateIndex
CREATE UNIQUE INDEX "roles_code_key" ON "roles"("code");

-- CreateIndex
CREATE UNIQUE INDEX "permissions_resource_action_key" ON "permissions"("resource", "action");

-- CreateIndex
CREATE UNIQUE INDEX "mfa_factors_account_id_key" ON "mfa_factors"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");
CREATE INDEX "sessions_account_id_idx" ON "sessions"("account_id");
CREATE INDEX "sessions_account_id_status_idx" ON "sessions"("account_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "one_time_tokens_token_hash_key" ON "one_time_tokens"("token_hash");
CREATE INDEX "one_time_tokens_account_id_idx" ON "one_time_tokens"("account_id");

-- CreateIndex
CREATE INDEX "security_audit_logs_occurred_at_idx" ON "security_audit_logs"("occurred_at");
CREATE INDEX "security_audit_logs_correlation_id_idx" ON "security_audit_logs"("correlation_id");
CREATE INDEX "security_audit_logs_actor_account_id_idx" ON "security_audit_logs"("actor_account_id");
CREATE INDEX "security_audit_logs_action_idx" ON "security_audit_logs"("action");
CREATE INDEX "security_audit_logs_outcome_idx" ON "security_audit_logs"("outcome");

-- AddForeignKey
ALTER TABLE "account_hospital_links" ADD CONSTRAINT "account_hospital_links_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_hospital_links" ADD CONSTRAINT "account_hospital_links_hospital_record_id_fkey"
    FOREIGN KEY ("hospital_record_id") REFERENCES "hospital_records"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_hospital_links" ADD CONSTRAINT "account_hospital_links_linked_by_account_id_fkey"
    FOREIGN KEY ("linked_by_account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_fkey"
    FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_fkey"
    FOREIGN KEY ("permission_id") REFERENCES "permissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_roles" ADD CONSTRAINT "account_roles_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "digital_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_roles" ADD CONSTRAINT "account_roles_role_id_fkey"
    FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "account_roles" ADD CONSTRAINT "account_roles_assigned_by_account_id_fkey"
    FOREIGN KEY ("assigned_by_account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mfa_factors" ADD CONSTRAINT "mfa_factors_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "digital_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "digital_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "one_time_tokens" ADD CONSTRAINT "one_time_tokens_account_id_fkey"
    FOREIGN KEY ("account_id") REFERENCES "digital_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_audit_logs" ADD CONSTRAINT "security_audit_logs_actor_account_id_fkey"
    FOREIGN KEY ("actor_account_id") REFERENCES "digital_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_records" ADD CONSTRAINT "idempotency_records_actor_account_id_fkey"
    FOREIGN KEY ("actor_account_id") REFERENCES "digital_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only immutability trigger on security_audit_logs (FR-015)
CREATE OR REPLACE FUNCTION prevent_security_audit_logs_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'security_audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_security_audit_logs_append_only
BEFORE UPDATE OR DELETE ON "security_audit_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_security_audit_logs_mutation();
