import { Prisma, type AppointmentModality } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';

export async function assertDemoEligibility(
  tx: Prisma.TransactionClient,
  patientId: string,
  modality: AppointmentModality,
  now: Date,
) {
  const [decision] = await tx.$queryRaw<{ eligible: boolean }[]>(
    demoEligibilityQuery(patientId, modality, now),
  );
  if (!decision?.eligible) {
    throw new HttpError(
      403,
      'DEMO_ELIGIBILITY_REQUIRED',
      'La modalidad no está habilitada para este trámite.',
    );
  }
}

/** Shared locking relation; batching callers retain the same FOR SHARE rows. */
export function demoEligibilityQuery(patientId: string, modality: AppointmentModality, now: Date) {
  return Prisma.sql`
    SELECT decision = 'ELIGIBLE' AS eligible
    FROM appointment_demo_eligibility
    WHERE patient_id = ${patientId}::uuid AND modality = ${modality}::"AppointmentModality"
      AND valid_from <= ${now} AND (valid_until IS NULL OR ${now} < valid_until)
    FOR SHARE
  `;
}
