import { randomUUID } from 'node:crypto';
import type {
  DemoEligibilityDecision,
  Prisma,
  SisCoverageDisplayStatus,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  buildSisCoverageProjection,
  type SisCoverageProjection,
} from './hospital-record-validation.js';

type Tx = Prisma.TransactionClient;

interface SisEligibilityRow {
  id: string;
  decision: DemoEligibilityDecision;
  valid_from: Date;
  valid_until: Date | null;
}

/**
 * Single SIS authority adapter over DemoEligibility (physical table: appointment_demo_eligibility).
 * Constrained fields governed by data-model.md §4:
 * - DemoEligibility.patient_id
 * - DemoEligibility.modality ('SIS' exclusively; PARTICULAR and REFERRED untouched)
 * - DemoEligibility.decision ('ELIGIBLE' | 'INELIGIBLE'; never updated in-place)
 * - DemoEligibility.valid_from
 * - DemoEligibility.valid_until (valid_until > valid_from; closed only when valid_from < now)
 * - DemoEligibility.fixture_ref ('manual_hra_intake' | 'manual_hra_correction')
 */
export async function readActiveSisCoverage(
  tx: Tx,
  patientId: string,
  now: Date,
): Promise<SisCoverageProjection> {
  const [active] = await tx.$queryRaw<SisEligibilityRow[]>`
    SELECT id, decision, valid_from, valid_until
    FROM appointment_demo_eligibility
    WHERE patient_id = ${patientId}::uuid
      AND modality = 'SIS'::"AppointmentModality"
      AND valid_from <= ${now}
      AND (valid_until IS NULL OR ${now} < valid_until)
    ORDER BY valid_from DESC, id DESC
    LIMIT 1
  `;
  return buildSisCoverageProjection(
    active ? { decision: active.decision, validFrom: active.valid_from } : null,
  );
}

export async function applySisCoverageTransition(
  tx: Tx,
  patientId: string,
  targetStatus: SisCoverageDisplayStatus,
  now: Date,
  fixtureRef: 'manual_hra_intake' | 'manual_hra_correction',
): Promise<{
  changed: boolean;
  previousStatus: SisCoverageDisplayStatus;
  projection: SisCoverageProjection;
}> {
  const rows = await tx.$queryRaw<SisEligibilityRow[]>`
    SELECT id, decision, valid_from, valid_until
    FROM appointment_demo_eligibility
    WHERE patient_id = ${patientId}::uuid
      AND modality = 'SIS'::"AppointmentModality"
    ORDER BY valid_from ASC, id ASC
    FOR UPDATE
  `;

  const active = rows.find(
    (row) => row.valid_from <= now && (row.valid_until === null || now < row.valid_until),
  );
  const currentProjection = buildSisCoverageProjection(
    active ? { decision: active.decision, validFrom: active.valid_from } : null,
  );

  if (targetStatus === currentProjection.status) {
    return {
      changed: false,
      previousStatus: currentProjection.status,
      projection: currentProjection,
    };
  }

  const hasFuturePeriod = rows.some((row) => row.valid_from > now);
  if (hasFuturePeriod) {
    throw new HttpError(
      409,
      'COVERAGE_PERIOD_CONFLICT',
      'Existe un período futuro de cobertura SIS incompatible con el instante actual.',
    );
  }

  if (active && active.valid_from.getTime() === now.getTime()) {
    throw new HttpError(
      409,
      'COVERAGE_PERIOD_CONFLICT',
      'Ya existe una decisión SIS registrada en el mismo instante; reintente en un instante posterior.',
    );
  }

  if (active) {
    await tx.$executeRaw`
      UPDATE appointment_demo_eligibility
      SET valid_until = ${now}
      WHERE id = ${active.id}::uuid
    `;
  }

  if (targetStatus === 'SIS_UNVERIFIED') {
    return {
      changed: true,
      previousStatus: currentProjection.status,
      projection: buildSisCoverageProjection(null),
    };
  }

  const decision: DemoEligibilityDecision =
    targetStatus === 'SIS_SIMULATED_ELIGIBLE' ? 'ELIGIBLE' : 'INELIGIBLE';

  await tx.$executeRaw`
    INSERT INTO appointment_demo_eligibility (
      id,
      patient_id,
      modality,
      decision,
      valid_from,
      valid_until,
      fixture_ref
    )
    VALUES (
      ${randomUUID()}::uuid,
      ${patientId}::uuid,
      'SIS'::"AppointmentModality",
      ${decision}::"DemoEligibilityDecision",
      ${now},
      NULL,
      ${fixtureRef}
    )
  `;

  return {
    changed: true,
    previousStatus: currentProjection.status,
    projection: buildSisCoverageProjection({ decision, validFrom: now }),
  };
}
