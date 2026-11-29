-- CreateEnum
CREATE TYPE "EstablishmentOperationalStatus" AS ENUM ('OPERATIONAL', 'SCHEDULED_MAINTENANCE');

-- AlterEnum (additive extension preserving all SPEC-001 AuditAction values)
ALTER TYPE "AuditAction" ADD VALUE 'ESTABLISHMENT_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'SPECIALTY_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'SPECIALTY_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'SPECIALTY_DEACTIVATED';
ALTER TYPE "AuditAction" ADD VALUE 'SPECIALTY_REACTIVATED';
ALTER TYPE "AuditAction" ADD VALUE 'CONSULTATION_ROOM_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'CONSULTATION_ROOM_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'CONSULTATION_ROOM_DEACTIVATED';
ALTER TYPE "AuditAction" ADD VALUE 'CONSULTATION_ROOM_REACTIVATED';

-- CreateTable
CREATE TABLE "hra_establishment" (
    "id" UUID NOT NULL,
    "singleton_key" SMALLINT NOT NULL DEFAULT 1,
    "institutional_code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "address" VARCHAR(255) NOT NULL,
    "contact_channel" VARCHAR(160) NOT NULL,
    "general_hours" VARCHAR(160) NOT NULL,
    "operational_status" "EstablishmentOperationalStatus" NOT NULL DEFAULT 'OPERATIONAL',
    "is_synthetic" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "hra_establishment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "hra_establishment_singleton_key_check" CHECK ("singleton_key" = 1),
    CONSTRAINT "hra_establishment_is_synthetic_check" CHECK ("is_synthetic" = true)
);

-- CreateTable
CREATE TABLE "specialties" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "code_normalized" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_normalized" VARCHAR(120) NOT NULL,
    "description" VARCHAR(300),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deactivated_at" TIMESTAMPTZ(6),
    "is_synthetic" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "specialties_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "specialties_is_synthetic_check" CHECK ("is_synthetic" = true),
    CONSTRAINT "specialties_active_deactivated_check" CHECK (
        ("is_active" = true AND "deactivated_at" IS NULL)
        OR ("is_active" = false AND "deactivated_at" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "consultation_rooms" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "specialty_id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "code_normalized" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "name_normalized" VARCHAR(120) NOT NULL,
    "internal_location" VARCHAR(160) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "deactivated_at" TIMESTAMPTZ(6),
    "is_synthetic" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "consultation_rooms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "consultation_rooms_is_synthetic_check" CHECK ("is_synthetic" = true),
    CONSTRAINT "consultation_rooms_active_deactivated_check" CHECK (
        ("is_active" = true AND "deactivated_at" IS NULL)
        OR ("is_active" = false AND "deactivated_at" IS NOT NULL)
    )
);

-- CreateIndex
CREATE UNIQUE INDEX "hra_establishment_singleton_key_key" ON "hra_establishment"("singleton_key");
CREATE UNIQUE INDEX "hra_establishment_institutional_code_key" ON "hra_establishment"("institutional_code");

-- CreateIndex
CREATE UNIQUE INDEX "specialties_establishment_id_code_normalized_key" ON "specialties"("establishment_id", "code_normalized");
CREATE UNIQUE INDEX "specialties_establishment_id_name_normalized_key" ON "specialties"("establishment_id", "name_normalized");
CREATE INDEX "specialties_establishment_id_is_active_name_normalized_id_idx" ON "specialties"("establishment_id", "is_active", "name_normalized", "id");
CREATE INDEX "specialties_establishment_id_name_normalized_id_idx" ON "specialties"("establishment_id", "name_normalized", "id");

-- CreateIndex
CREATE UNIQUE INDEX "consultation_rooms_establishment_id_code_normalized_key" ON "consultation_rooms"("establishment_id", "code_normalized");
CREATE UNIQUE INDEX "consultation_rooms_establishment_id_name_normalized_key" ON "consultation_rooms"("establishment_id", "name_normalized");
CREATE INDEX "consultation_rooms_specialty_id_is_active_idx" ON "consultation_rooms"("specialty_id", "is_active");
CREATE INDEX "consultation_rooms_establishment_id_specialty_id_is_active__idx" ON "consultation_rooms"("establishment_id", "specialty_id", "is_active", "name_normalized", "id");
CREATE INDEX "consultation_rooms_establishment_id_is_active_name_normaliz_idx" ON "consultation_rooms"("establishment_id", "is_active", "name_normalized", "id");

-- AddForeignKey
ALTER TABLE "specialties" ADD CONSTRAINT "specialties_establishment_id_fkey"
    FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_rooms" ADD CONSTRAINT "consultation_rooms_establishment_id_fkey"
    FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_rooms" ADD CONSTRAINT "consultation_rooms_specialty_id_fkey"
    FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Physical deletion prevention triggers (FR-001, FR-005, FR-008)
CREATE OR REPLACE FUNCTION prevent_hra_establishment_delete()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'hra_establishment cannot be deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_hra_establishment_no_delete
    BEFORE DELETE ON "hra_establishment"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_hra_establishment_delete();

CREATE OR REPLACE FUNCTION prevent_specialties_delete()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'specialties uses logical deactivation only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_specialties_no_delete
    BEFORE DELETE ON "specialties"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_specialties_delete();

CREATE OR REPLACE FUNCTION prevent_consultation_rooms_delete()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'consultation_rooms uses logical deactivation only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_consultation_rooms_no_delete
    BEFORE DELETE ON "consultation_rooms"
    FOR EACH ROW
    EXECUTE FUNCTION prevent_consultation_rooms_delete();
