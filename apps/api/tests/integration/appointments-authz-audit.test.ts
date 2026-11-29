import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
  waitForBlockedTransactions,
} from './appointments-fixture.js';
import { schedulingActor } from './scheduling-http-fixture.js';
import { deriveAdvisoryLockKey } from '../../src/shared/http/idempotency.middleware.js';

it('observes both PostgreSQL arrival orders between reservation and blocking', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, other, admission, draft, path } = await publishedAppointmentFixture(f);
    const { items } = (await patient.get(path).expect(200)).body;
    const coordinator = await f.connect();
    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(coordinator, 'SELECT pg_backend_pid() AS pid');
    for (const index of [0, 1]) {
      const holder = index === 0 ? patient : other;
      const slot = items[index];
      const reserve = () =>
        holder
          .send(
            'post',
            '/appointments',
            {
              targetSlotId: slot.id,
              modality: 'SIS',
              confirmed: true,
            },
            randomUUID(),
          )
          .then((reply) => reply);
      const block = () =>
        admission
          .send(
            'post',
            '/admin/scheduling/exceptions',
            {
              date: '2026-12-01',
              startLocal: index === 0 ? '08:00' : '08:20',
              endLocal: index === 0 ? '08:20' : '08:40',
              targetType: 'SCHEDULE',
              targetId: draft.id,
              reasonCode: 'ABSENCE',
            },
            randomUUID(),
          )
          .then((reply) => reply);
      await coordinator.query('BEGIN');
      await coordinator.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
      const first = index === 0 ? reserve() : block();
      let second: ReturnType<typeof reserve> | undefined;
      try {
        await waitForBlockedTransactions(observer, pid, 1);
        second = index === 0 ? block() : reserve();
        await waitForBlockedTransactions(observer, pid, 2);
      } finally {
        await coordinator.query('ROLLBACK');
        await Promise.allSettled([first, second]);
      }
      expect((await first).status).toBe(201);
      const result = await second;
      expect(result?.status).toBe(index === 0 ? 201 : 409);
      if (index === 1) expect(result?.body.code).toBe('SLOT_UNAVAILABLE');
    }
    expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
    const result = await queryOne<{ count: number }>(
      observer,
      'SELECT count(*)::int AS count FROM appointment_impacts',
    );
    expect(result.count).toBe(1);
  } finally {
    await f.dispose();
  }
}, 35_000);

it('revalidates session and permissions after the idempotency lock before replay', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, app, path } = await publishedAppointmentFixture(f);
    const stranger = await schedulingActor(app, 'ADMIN_SEGURIDAD');
    const slot = (await patient.get(path).expect(200)).body.items[0];
    const input = { targetSlotId: slot.id, modality: 'SIS', confirmed: true };
    await stranger.send('post', '/appointments', input, randomUUID()).expect(403);
    const key = randomUUID();
    await patient.send('post', '/appointments', input, key).expect(201);
    const coordinator = await f.connect();
    const observer = await f.connect();
    const { pid } = await queryOne<{ pid: number }>(coordinator, 'SELECT pg_backend_pid() AS pid');
    const lock = deriveAdvisoryLockKey(patient.account.id, 'confirmOwnAppointment', key);
    await coordinator.query('BEGIN');
    await coordinator.query('SELECT pg_advisory_xact_lock($1)', [lock.toString()]);
    const replay = patient.send('post', '/appointments', input, key).then((reply) => reply);
    try {
      await waitForBlockedTransactions(observer, pid, 1);
      await coordinator.query(`DELETE FROM role_permissions rp USING roles r,permissions p
        WHERE rp.role_id=r.id AND rp.permission_id=p.id AND r.code='PACIENTE'
        AND p.resource='appointment' AND p.action='book_own'`);
      await coordinator.query('COMMIT');
    } finally {
      await coordinator.query('ROLLBACK');
    }
    const response = await replay;
    expect(response.status).toBe(403);
    expect(response.headers['idempotency-replayed']).toBeUndefined();
    expect(await f.db.prisma.appointmentReceipt.count()).toBe(1);
  } finally {
    await f.dispose();
  }
}, 35_000);
