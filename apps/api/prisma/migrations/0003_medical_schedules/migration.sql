CREATE EXTENSION IF NOT EXISTS btree_gist;

-- CreateEnum
CREATE TYPE "ScheduleState" AS ENUM ('PREPARED', 'PUBLISHED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "SchedulingCalendarMode" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "scheduling_policy_revisions" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "zone" VARCHAR(64) NOT NULL,
    "effective_from" TIMESTAMPTZ(3) NOT NULL,
    "effective_until" TIMESTAMPTZ(3),
    "horizon_days" INTEGER NOT NULL,
    "slot_minutes" INTEGER NOT NULL,
    "weekdays" INTEGER[],

    CONSTRAINT "scheduling_policy_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduling_shift_windows" (
    "id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "code" VARCHAR(16) NOT NULL,
    "start_local" TIME(0) NOT NULL,
    "end_local" TIME(0) NOT NULL,
    "max_capacity" INTEGER NOT NULL,

    CONSTRAINT "scheduling_shift_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scheduling_calendar_overrides" (
    "id" UUID NOT NULL,
    "policy_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "mode" "SchedulingCalendarMode" NOT NULL,
    "shift_codes" VARCHAR(16)[],

    CONSTRAINT "scheduling_calendar_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "physicians" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "code_normalized" VARCHAR(32) NOT NULL,
    "display_name" VARCHAR(120) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "physicians_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "physician_specialties" (
    "physician_id" UUID NOT NULL,
    "specialty_id" UUID NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "physician_specialties_pkey" PRIMARY KEY ("physician_id","specialty_id")
);

-- CreateTable
CREATE TABLE "physician_availability" (
    "id" UUID NOT NULL,
    "physician_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "physician_availability_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedules" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "current_revision_id" UUID NOT NULL,
    "state" "ScheduleState" NOT NULL DEFAULT 'PREPARED',

    CONSTRAINT "schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_revisions" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "revision" INTEGER NOT NULL,
    "policy_id" UUID NOT NULL,
    "shift_id" UUID NOT NULL,
    "physician_id" UUID NOT NULL,
    "specialty_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "capacity" INTEGER NOT NULL,

    CONSTRAINT "schedule_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_occupancies" (
    "schedule_id" UUID NOT NULL,
    "physician_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "schedule_occupancies_pkey" PRIMARY KEY ("schedule_id")
);

-- CreateTable
CREATE TABLE "availability_slots" (
    "id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "physician_id" UUID NOT NULL,
    "specialty_id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "availability_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schedule_revision_slots" (
    "schedule_id" UUID NOT NULL,
    "revision_id" UUID NOT NULL,
    "slot_id" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,

    CONSTRAINT "schedule_revision_slots_pkey" PRIMARY KEY ("revision_id","slot_id")
);

-- CreateTable
CREATE TABLE "slot_suppressions" (
    "slot_id" UUID NOT NULL,
    "suppressed_at" TIMESTAMPTZ(3) NOT NULL,
    "reason_code" VARCHAR(64) NOT NULL,

    CONSTRAINT "slot_suppressions_pkey" PRIMARY KEY ("slot_id")
);

-- CreateTable
CREATE TABLE "schedule_exceptions" (
    "id" UUID NOT NULL,
    "establishment_id" UUID NOT NULL,
    "schedule_id" UUID,
    "physician_id" UUID,
    "room_id" UUID,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "ends_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "reason_code" VARCHAR(64) NOT NULL,

    CONSTRAINT "schedule_exceptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "scheduling_policy_revisions_establishment_id_version_key" ON "scheduling_policy_revisions"("establishment_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "scheduling_policy_revisions_establishment_id_effective_from_key" ON "scheduling_policy_revisions"("establishment_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "scheduling_shift_windows_policy_id_code_key" ON "scheduling_shift_windows"("policy_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "scheduling_shift_windows_policy_id_id_key" ON "scheduling_shift_windows"("policy_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "scheduling_calendar_overrides_policy_id_local_date_key" ON "scheduling_calendar_overrides"("policy_id", "local_date");

-- CreateIndex
CREATE UNIQUE INDEX "physicians_establishment_id_code_normalized_key" ON "physicians"("establishment_id", "code_normalized");

-- CreateIndex
CREATE INDEX "physician_specialties_specialty_id_idx" ON "physician_specialties"("specialty_id");

-- CreateIndex
CREATE INDEX "physician_availability_physician_id_local_date_is_active_idx" ON "physician_availability"("physician_id", "local_date", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "schedules_id_current_revision_id_key" ON "schedules"("id", "current_revision_id");

-- CreateIndex
CREATE INDEX "schedule_revisions_physician_id_local_date_shift_id_idx" ON "schedule_revisions"("physician_id", "local_date", "shift_id");

-- CreateIndex
CREATE INDEX "schedule_revisions_specialty_id_idx" ON "schedule_revisions"("specialty_id");

-- CreateIndex
CREATE INDEX "schedule_revisions_room_id_idx" ON "schedule_revisions"("room_id");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_revisions_schedule_id_revision_key" ON "schedule_revisions"("schedule_id", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_revisions_schedule_id_id_key" ON "schedule_revisions"("schedule_id", "id");

-- CreateIndex
CREATE INDEX "availability_slots_starts_at_id_idx" ON "availability_slots"("starts_at", "id");

-- CreateIndex
CREATE INDEX "availability_slots_physician_id_starts_at_idx" ON "availability_slots"("physician_id", "starts_at");

-- CreateIndex
CREATE INDEX "availability_slots_specialty_id_starts_at_idx" ON "availability_slots"("specialty_id", "starts_at");

-- CreateIndex
CREATE INDEX "availability_slots_room_id_idx" ON "availability_slots"("room_id");

-- CreateIndex
CREATE UNIQUE INDEX "availability_slots_identity_key" ON "availability_slots"("schedule_id", "physician_id", "specialty_id", "room_id", "starts_at", "ends_at");

-- CreateIndex
CREATE UNIQUE INDEX "availability_slots_schedule_id_id_key" ON "availability_slots"("schedule_id", "id");

-- CreateIndex
CREATE INDEX "schedule_revision_slots_slot_id_idx" ON "schedule_revision_slots"("slot_id");

-- CreateIndex
CREATE UNIQUE INDEX "schedule_revision_slots_revision_id_ordinal_key" ON "schedule_revision_slots"("revision_id", "ordinal");

-- CreateIndex
CREATE INDEX "schedule_exceptions_schedule_id_starts_at_idx" ON "schedule_exceptions"("schedule_id", "starts_at");

-- CreateIndex
CREATE INDEX "schedule_exceptions_physician_id_starts_at_idx" ON "schedule_exceptions"("physician_id", "starts_at");

-- CreateIndex
CREATE INDEX "schedule_exceptions_room_id_starts_at_idx" ON "schedule_exceptions"("room_id", "starts_at");

-- AddForeignKey
ALTER TABLE "scheduling_policy_revisions" ADD CONSTRAINT "scheduling_policy_revisions_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduling_shift_windows" ADD CONSTRAINT "scheduling_shift_windows_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "scheduling_policy_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scheduling_calendar_overrides" ADD CONSTRAINT "scheduling_calendar_overrides_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "scheduling_policy_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physicians" ADD CONSTRAINT "physicians_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physician_specialties" ADD CONSTRAINT "physician_specialties_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physician_specialties" ADD CONSTRAINT "physician_specialties_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "physician_availability" ADD CONSTRAINT "physician_availability_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_id_current_revision_id_fkey" FOREIGN KEY ("id", "current_revision_id") REFERENCES "schedule_revisions"("schedule_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "scheduling_policy_revisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_policy_id_shift_id_fkey" FOREIGN KEY ("policy_id", "shift_id") REFERENCES "scheduling_shift_windows"("policy_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revisions" ADD CONSTRAINT "schedule_revisions_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "consultation_rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_occupancies" ADD CONSTRAINT "schedule_occupancies_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_occupancies" ADD CONSTRAINT "schedule_occupancies_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_occupancies" ADD CONSTRAINT "schedule_occupancies_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "consultation_rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_slots" ADD CONSTRAINT "availability_slots_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_slots" ADD CONSTRAINT "availability_slots_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_slots" ADD CONSTRAINT "availability_slots_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "specialties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "availability_slots" ADD CONSTRAINT "availability_slots_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "consultation_rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revision_slots" ADD CONSTRAINT "schedule_revision_slots_schedule_id_revision_id_fkey" FOREIGN KEY ("schedule_id", "revision_id") REFERENCES "schedule_revisions"("schedule_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_revision_slots" ADD CONSTRAINT "schedule_revision_slots_schedule_id_slot_id_fkey" FOREIGN KEY ("schedule_id", "slot_id") REFERENCES "availability_slots"("schedule_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slot_suppressions" ADD CONSTRAINT "slot_suppressions_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "availability_slots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_establishment_id_fkey" FOREIGN KEY ("establishment_id") REFERENCES "hra_establishment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "physicians"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "schedule_exceptions" ADD CONSTRAINT "schedule_exceptions_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "consultation_rooms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Physical guards not representable in Prisma.
ALTER TABLE "scheduling_policy_revisions"
  ADD CONSTRAINT "scheduling_policy_revisions_valid"
  CHECK ("version" > 0 AND "horizon_days" > 0 AND "slot_minutes" > 0
    AND "zone" = 'America/Lima'
    AND "weekdays" IS NOT NULL AND cardinality("weekdays") BETWEEN 1 AND 7
    AND array_position("weekdays", NULL) IS NULL AND "weekdays" <@ ARRAY[1,2,3,4,5,6,7]
    AND ("effective_until" IS NULL OR "effective_from" < "effective_until")),
  ADD CONSTRAINT "scheduling_policy_revisions_no_overlap"
  EXCLUDE USING gist ("establishment_id" WITH =,
    tstzrange("effective_from", "effective_until", '[)') WITH &&);

ALTER TABLE "scheduling_shift_windows"
  ADD CONSTRAINT "scheduling_shift_windows_valid"
  CHECK ("start_local" < "end_local" AND "max_capacity" >= 0);

ALTER TABLE "scheduling_calendar_overrides"
  ADD CONSTRAINT "scheduling_calendar_overrides_valid"
  CHECK ("shift_codes" IS NOT NULL AND array_position("shift_codes", NULL) IS NULL
    AND (("mode" = 'OPEN' AND cardinality("shift_codes") > 0)
      OR ("mode" = 'CLOSED' AND cardinality("shift_codes") = 0)));

ALTER TABLE "physicians"
  ADD CONSTRAINT "physicians_code_version_valid"
  CHECK ("version" > 0 AND "code_normalized" ~ '^[A-Z0-9][A-Z0-9_-]{1,31}$'
    AND length(trim("display_name")) >= 3);
ALTER TABLE "physician_availability"
  ADD CONSTRAINT "physician_availability_interval_valid" CHECK ("starts_at" < "ends_at");

ALTER TABLE "schedules"
  ADD CONSTRAINT "schedules_version_valid" CHECK ("version" > 0);
ALTER TABLE "schedule_revisions"
  ADD CONSTRAINT "schedule_revisions_valid"
  CHECK ("revision" > 0 AND "capacity" >= 0 AND "starts_at" < "ends_at");

ALTER TABLE "schedule_occupancies"
  ADD CONSTRAINT "schedule_occupancies_interval_valid" CHECK ("starts_at" < "ends_at"),
  ADD CONSTRAINT "schedule_occupancies_physician_overlap"
    EXCLUDE USING gist ("physician_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&),
  ADD CONSTRAINT "schedule_occupancies_room_overlap"
    EXCLUDE USING gist ("room_id" WITH =, tstzrange("starts_at", "ends_at", '[)') WITH &&);

ALTER TABLE "availability_slots"
  ADD CONSTRAINT "availability_slots_interval_valid" CHECK ("starts_at" < "ends_at");
ALTER TABLE "schedule_revision_slots"
  ADD CONSTRAINT "schedule_revision_slots_ordinal_valid" CHECK ("ordinal" >= 0);
ALTER TABLE "schedule_exceptions"
  ADD CONSTRAINT "schedule_exceptions_target_valid"
  CHECK (num_nonnulls("schedule_id", "physician_id", "room_id") = 1 AND "starts_at" < "ends_at");
