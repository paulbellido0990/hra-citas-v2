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

it.each(['catalog', 'withdraw', 'edit', 'policy'] as const)(
  'serializes both arrival orders for %s with one durable result',
  async (kind) => {
    for (const reservationFirst of [true, false]) {
      const f = await createAppointmentsTestDatabase();
      try {
        const { patient, admission, draft, app, path } = await publishedAppointmentFixture(f);
        const security = await schedulingActor(app, 'ADMIN_SEGURIDAD');
        const offer = (await patient.get(path).expect(200)).body;
        const selected = offer.items[1];
        const scheduled = await f.db.prisma.schedule.findUniqueOrThrow({ where: { id: draft.id } });
        const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
          where: { code: 'CONS-101' },
        });
        const schedule = '/admin/scheduling/schedules/' + draft.id;
        const current = (await security.get('/admin/scheduling/policy').expect(200)).body;
        const reserve = () =>
          patient
            .send(
              'post',
              '/appointments',
              {
                targetSlotId: selected.id,
                modality: 'SIS',
                confirmed: true,
              },
              randomUUID(),
            )
            .then((response) => response);
        const change = () => {
          switch (kind) {
            case 'catalog':
              return security.send(
                'post',
                '/admin/consultation-rooms/' + room.id + '/deactivate',
                {},
                randomUUID(),
              );
            case 'withdraw':
              return admission.send(
                'post',
                schedule + '/withdraw',
                {
                  expectedVersion: scheduled.version,
                  reasonCode: 'SCHEDULE_CORRECTION',
                },
                randomUUID(),
              );
            case 'edit':
              return admission.send(
                'patch',
                schedule,
                {
                  date: '2026-12-01',
                  shiftCode: 'AM',
                  physicianId: draft.physicianId,
                  specialtyId: room.specialtyId,
                  roomId: room.id,
                  startLocal: '08:00',
                  endLocal: '09:00',
                  expectedVersion: scheduled.version,
                  reasonCode: 'CAPACITY_ADJUSTMENT',
                  capacity: 1,
                },
                randomUUID(),
              );
            case 'policy':
              return security.send(
                'put',
                '/admin/scheduling/policy',
                {
                  expectedVersion: current.version,
                  reasonCode: 'DEMO_CONFIGURATION',
                  zone: current.zone,
                  horizonDays: current.horizonDays,
                  slotMinutes: current.slotMinutes,
                  weekdays: current.weekdays,
                  effectiveUntil: null,
                  shifts: current.shifts,
                  overrides: [{ date: '2026-12-01', mode: 'CLOSED' }],
                },
                randomUUID(),
              );
          }
        };
        const mutation = () => change().then((response) => response);
        const coordinator = await f.connect();
        const observer = await f.connect();
        const { pid } = await queryOne<{ pid: number }>(
          coordinator,
          'SELECT pg_backend_pid() AS pid',
        );
        await coordinator.query('BEGIN');
        await coordinator.query(
          'SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE',
        );
        const first = (reservationFirst ? reserve : mutation)();
        let second: ReturnType<typeof reserve> | undefined;
        try {
          await waitForBlockedTransactions(observer, pid, 1);
          second = (reservationFirst ? mutation : reserve)();
          await waitForBlockedTransactions(observer, pid, 2);
        } finally {
          await coordinator.query('ROLLBACK');
          await Promise.allSettled([first, second]);
        }
        const changeResponse = await (reservationFirst ? second : first);
        expect(changeResponse?.status, JSON.stringify(changeResponse?.body)).toBe(
          kind === 'edit' ? 409 : 200,
        );
        const booking = await (reservationFirst ? first : second);
        if (kind === 'edit') {
          expect(changeResponse?.body.code).toBe('WITHDRAW_FIRST');
          expect(booking?.status).toBe(201);
          expect(await f.db.prisma.appointmentImpact.count()).toBe(0);
          const withdrawn = await admission
            .send(
              'post',
              schedule + '/withdraw',
              {
                expectedVersion: scheduled.version,
                reasonCode: 'SCHEDULE_CORRECTION',
              },
              randomUUID(),
            )
            .expect(200);
          const revised = await admission
            .send(
              'patch',
              schedule,
              {
                date: '2026-12-01',
                shiftCode: 'AM',
                physicianId: draft.physicianId,
                specialtyId: room.specialtyId,
                roomId: room.id,
                startLocal: '08:00',
                endLocal: '09:00',
                capacity: 1,
                reasonCode: 'CAPACITY_ADJUSTMENT',
                expectedVersion: withdrawn.body.version,
              },
              randomUUID(),
            )
            .expect(200);
          await admission
            .send(
              'post',
              schedule + '/publish',
              {
                expectedVersion: revised.body.version,
                reasonCode: 'SCHEDULE_CORRECTION',
              },
              randomUUID(),
            )
            .expect(200);
          expect(
            await f.db.prisma.appointmentImpact.findMany({
              select: { assignmentId: true, resolvedAt: true },
            }),
          ).toEqual([{ assignmentId: booking!.body.assignmentId, resolvedAt: null }]);
          expect(
            (await patient.get(path).expect(200)).body.items.map((item: { id: string }) => item.id),
          ).not.toContain(selected.id);
          continue;
        }
        expect(booking?.status, JSON.stringify(booking?.body)).toBe(reservationFirst ? 201 : 409);
        const impacts = await f.db.prisma.appointmentImpact.findMany();
        expect(impacts).toHaveLength(reservationFirst ? 1 : 0);
        if (reservationFirst) {
          expect(impacts[0]).toMatchObject({
            appointmentId: booking!.body.appointmentId,
            assignmentId: booking!.body.assignmentId,
            resolvedAt: null,
          });
          expect(await f.db.prisma.appointmentOccupancy.count()).toBe(1);
        } else {
          expect(booking?.body.code).toBe('SLOT_UNAVAILABLE');
          expect(await f.db.prisma.appointmentOccupancy.count()).toBe(0);
        }
        const after = (await patient.get(path).expect(200)).body;
        expect(after.items.map((item: { id: string }) => item.id)).not.toContain(selected.id);
      } finally {
        await f.dispose();
      }
    }
  },
  50_000,
);
