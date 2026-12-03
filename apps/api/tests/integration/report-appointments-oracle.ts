import type { Pool } from 'pg';
export async function readAppointmentOracle(pool: Pool) {
  const { rows } = await pool.query<{ state: string; amount: number }>(
    `SELECT a.state, count(*)::int AS amount
     FROM appointments a JOIN appointment_assignments x ON x.appointment_id=a.id
     LEFT JOIN appointment_assignments newer ON newer.appointment_id=x.appointment_id AND newer.ordinal>x.ordinal
     WHERE newer.id IS NULL AND x.local_date='2026-12-01' AND a.modality='SIS'
     GROUP BY a.state`,
  );
  const states = { CONFIRMED: 0, CANCELLED: 0, ATTENDED: 0, NO_SHOW: 0 };
  for (const { state, amount } of rows) states[state as keyof typeof states] = amount;
  return states;
}
