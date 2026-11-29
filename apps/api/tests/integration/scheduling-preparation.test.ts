import { expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import {
  createSchedulingTestDatabase,
  schedulingClock,
  waitForBlockedTransactions,
} from './scheduling-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

it('serializes both arrival orders for physician overlap, room overlap and accumulated shift capacity', async () => {
  const f = await createSchedulingTestDatabase();
  try {
    f.deploy();
    const prisma = f.db.prisma;
    await seedSyntheticData(prisma);
    await prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
    const clock = schedulingClock('2026-12-01T12:00:00Z');
    const app = createApp({
      db: f.db,
      clock: clock.now,
      env: parseEnv({
        ...process.env,
        DATABASE_URL: f.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
      }),
    });
    const admin = await schedulingActor(app, 'ADMIN_SEGURIDAD');
    const a = await schedulingActor(app, 'ADMISION_HRA');
    const b = await schedulingActor(app, 'ADMISION_HRA');
    const base = '/admin/scheduling';
    const { id, version, effectiveFrom, ...config } = (
      await admin.get(base + '/policy').expect(200)
    ).body;
    expect(id && effectiveFrom).toBeTruthy();
    await admin
      .send('put', base + '/policy', {
        ...config,
        shifts: config.shifts.map((shift: { code: string }) =>
          shift.code === 'AM' ? { ...shift, maxCapacity: 3 } : shift,
        ),
        expectedVersion: version,
        reasonCode: 'DEMO_CONFIGURATION',
      })
      .expect(200);
    const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
    const secondRoom = (
      await admin
        .send('post', '/admin/consultation-rooms', {
          specialtyId: room.specialtyId,
          code: 'SCHED-TEST-02',
          name: 'Consultorio sintético dos',
          internalLocation: 'Sector sintético',
        })
        .expect(201)
    ).body;
    const days = [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-07',
    ];
    async function physician(code: string) {
      const row = (
        await a
          .send('post', base + '/physicians', {
            code,
            displayName: 'Médico sintético ' + code,
            specialtyIds: [room.specialtyId],
          })
          .expect(201)
      ).body;
      await a
        .send('put', base + '/physicians/' + row.id + '/availability', {
          expectedVersion: row.version,
          windows: days.map((date) => ({ date, startLocal: '08:00', endLocal: '12:00' })),
          reasonCode: 'SCHEDULE_CORRECTION',
        })
        .expect(200);
      return row.id as string;
    }
    const first = await physician('RACE-ONE');
    const second = await physician('RACE-TWO');
    const locker = await f.connect();
    const observer = await f.connect();
    const pid = (await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      .pid;
    const times: number[] = [];
    for (const [index, date] of days.entries()) {
      const mode = Math.floor(index / 2);
      const initial = {
        date,
        physicianId: first,
        roomId: room.id,
        specialtyId: room.specialtyId,
        shiftCode: 'AM',
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: mode === 2 ? 2 : 1,
      };
      const contender =
        mode === 0
          ? { ...initial, roomId: secondRoom.id }
          : mode === 1
            ? { ...initial, physicianId: second }
            : { ...initial, startLocal: '09:00', endLocal: '10:00' };
      const ordered = index % 2 === 0 ? [initial, contender] : [contender, initial];
      await locker.query('BEGIN');
      try {
        await locker.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
        const start = performance.now();
        const one = a.send('post', base + '/schedules', ordered[0]!).then((result) => result);
        let two: typeof one | undefined;
        try {
          await waitForBlockedTransactions(observer, pid, 1);
          two = b.send('post', base + '/schedules', ordered[1]!).then((result) => result);
          await waitForBlockedTransactions(observer, pid, 2);
          times.push(Math.round(performance.now() - start));
        } finally {
          await locker.query('ROLLBACK');
          const [success, denied] = await Promise.all([one, two]);
          expect(success.status).toBe(201);
          expect(denied?.status).toBe(409);
          expect(denied?.body.code).toBe(mode === 2 ? 'CAPACITY_EXCEEDED' : 'SCHEDULE_OVERLAP');
        }
      } finally {
        await locker.query('ROLLBACK');
      }
    }
    const calendar = ['2026-12-08', '2026-12-09'];
    const physicianProfile = await prisma.physician.findUniqueOrThrow({ where: { id: first } });
    await a
      .send('put', base + '/physicians/' + first + '/availability', {
        expectedVersion: physicianProfile.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [...days, ...calendar].map((date) => ({
          date,
          startLocal: '08:00',
          endLocal: '12:00',
        })),
      })
      .expect(200);
    const roomPath = '/admin/consultation-rooms/' + room.id;
    for (const [index, date] of calendar.entries()) {
      const assignment = {
        date,
        physicianId: first,
        specialtyId: room.specialtyId,
        roomId: room.id,
        shiftCode: 'AM',
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: 1,
      };
      const prepared = (await a.send('post', base + '/schedules', assignment).expect(201)).body;
      const retire = () => admin.send('post', roomPath + '/deactivate', {});
      const edit = () =>
        a.send('patch', base + '/schedules/' + prepared.id, {
          ...assignment,
          capacity: 2,
          expectedVersion: prepared.version,
          reasonCode: 'CAPACITY_ADJUSTMENT',
        });
      const [firstOperation, secondOperation] = index === 0 ? [retire, edit] : [edit, retire];
      await locker.query('BEGIN');
      try {
        await locker.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
        const leading = firstOperation().then((reply) => reply);
        let trailing: typeof leading | undefined;
        try {
          await waitForBlockedTransactions(observer, pid, 1);
          trailing = secondOperation().then((reply) => reply);
          await waitForBlockedTransactions(observer, pid, 2);
        } finally {
          await locker.query('ROLLBACK');
          const [one, two] = await Promise.all([leading, trailing]);
          expect(one.status).toBe(200);
          expect(two?.status).toBe(index === 0 ? 409 : 200);
          if (index === 0) expect(two?.body.code).toBe('INVALID_ASSIGNMENT');
        }
      } finally {
        await locker.query('ROLLBACK');
      }
      await admin.send('post', roomPath + '/reactivate', {}).expect(200);
    }
    const sunday = '2026-12-06';
    const planning = {
      date: sunday,
      physicianId: first,
      roomId: room.id,
      specialtyId: room.specialtyId,
      shiftCode: 'AM',
      startLocal: '08:00',
      endLocal: '09:00',
      capacity: 0,
    };
    const profile = await prisma.physician.findUniqueOrThrow({ where: { id: first } });
    await a
      .send('put', base + '/physicians/' + first + '/availability', {
        expectedVersion: profile.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: [...days, sunday].map((date) => ({
          date,
          startLocal: '08:00',
          endLocal: '12:00',
        })),
      })
      .expect(200);
    await a.send('post', base + '/schedules', planning).expect(409);
    const today = { ...planning, date: '2026-12-10' };
    await a.send('post', base + '/schedules', today).expect(409);
    const {
      id: policyId,
      version: latest,
      effectiveFrom: latestStart,
      ...terms
    } = (await admin.get(base + '/policy').expect(200)).body;
    expect(policyId && latestStart).toBeTruthy();
    clock.set('2026-12-01T12:01:00Z');
    await admin
      .send('put', base + '/policy', {
        ...terms,
        expectedVersion: latest,
        reasonCode: 'DEMO_CONFIGURATION',
        overrides: [
          { date: sunday, mode: 'OPEN', shiftCodes: ['AM'] },
          { date: '2026-12-07', mode: 'CLOSED' },
        ],
      })
      .expect(200);
    await a.send('post', base + '/schedules', { ...planning, capacity: -1 }).expect(400);
    await a.send('post', base + '/schedules', { ...planning, capacity: 0.5 }).expect(400);
    await a.send('post', base + '/schedules', { ...planning, date: '2026-12-07' }).expect(409);
    const zero = (await a.send('post', base + '/schedules', planning).expect(201)).body;
    await a
      .send('post', base + '/schedules/' + zero.id + '/publish', {
        expectedVersion: zero.version,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    expect((await a.get('/scheduling/availability?date=' + sunday).expect(200)).body.total).toBe(0);
    clock.set('2026-12-01T12:59:00Z');
    const clockActor = await schedulingActor(app, 'ADMISION_HRA');
    await locker.query('BEGIN');
    await locker.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
    const waiting = clockActor
      .send('post', base + '/schedules', {
        date: days[0],
        physicianId: first,
        roomId: room.id,
        specialtyId: room.specialtyId,
        shiftCode: 'AM',
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: 0,
      })
      .then((result) => result);
    try {
      await waitForBlockedTransactions(observer, pid, 1);
      clock.set('2026-12-01T13:00:00Z');
    } finally {
      await locker.query('ROLLBACK');
    }
    const expired = await waiting;
    expect(expired.status).toBe(409);
    expect(expired.body.code).toBe('OUTSIDE_POLICY');
    console.info('Scheduling singleton barriers observed (ms):', times.join(', '));
    expect(await prisma.scheduleOccupancy.count()).toBe(9);
    expect(await prisma.scheduleRevision.count()).toBe(10);
    await app.drainBackgroundWork();
  } finally {
    await f.dispose();
  }
}, 30_000);
