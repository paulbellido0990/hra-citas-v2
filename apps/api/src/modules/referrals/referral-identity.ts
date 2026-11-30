import { z } from 'zod';
import type { ReferralReturn } from '../../generated/prisma/client.js';

export const referralLabel = 'Referencia simulada - no es REFCON oficial';
export const referralUuid = z.uuid().transform((value) => value.toLowerCase());

export function projectReturn(row: ReferralReturn, version: number) {
  return {
    returnId: row.id,
    referralId: row.referralId,
    appointmentId: row.appointmentId,
    outcome: row.outcome,
    recordedAt: row.recordedAt.toISOString(),
    version,
    state: 'ACCEPTED',
    simulationLabel: 'Contrarreferencia simulada - no es REFCON oficial',
  };
}
