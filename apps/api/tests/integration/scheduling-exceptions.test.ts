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

it('keeps occupancy and suppresses each slot once when blockers race publication, capacity changes and reactivation in either order', async () => {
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
    const a = await schedulingActor(app, 'ADMISION_HRA');
    const b = await schedulingActor(app, 'ADMISION_HRA');
    const patient = await schedulingActor(app, 'PACIENTE');
    const base = '/admin/scheduling';
    const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
    const physician = (
      await a
        .send('post', base + '/physicians', {
          code: 'SYN-BLOCKS',
          displayName: 'Médico sintético Bloqueos',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    const dates = [
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-07',
    ];
    const windows = dates.map((date) => ({ date, startLocal: '08:00', endLocal: '09:00' }));
    await a
      .send('put', base + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        windows,
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const holder = await f.connect();
    const observer = await f.connect();
    const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
      .pid;
    for (const [index, window] of windows.entries()) {
      const mode = Math.floor(index / 2);
      const assignment = {
        ...window,
        physicianId: physician.id,
        specialtyId: room.specialtyId,
        roomId: room.id,
        shiftCode: 'AM',
      };
      const prepared = (
        await a
          .send('post', base + '/schedules', {
            ...assignment,
            capacity: mode === 1 ? 1 : 2,
          })
          .expect(201)
      ).body;
      const path = base + '/schedules/' + prepared.id;
      const target = {
        date: window.date,
        startLocal: '08:00',
        endLocal: '08:20',
        targetType: 'SCHEDULE',
        targetId: prepared.id,
        reasonCode: 'ABSENCE',
      };
      const reasonCode = 'SCHEDULE_CORRECTION';
      const publish = (expectedVersion: number) =>
        a.send('post', path + '/publish', { expectedVersion, reasonCode }).expect(200);
      const block = () => b.send('post', base + '/exceptions', target).expect(201);
      const physicianRoute = base + '/physicians/' + physician.id;
      const current = await prisma.physician.findUniqueOrThrow({ where: { id: physician.id } });
      const profile = {
        code: current.codeNormalized,
        displayName: current.displayName,
        specialtyIds: [room.specialtyId],
        reasonCode,
      };
      const beforeRace = mode === 2 ? (await publish(prepared.version)).body : null;
      if (mode === 2)
        await a
          .send('patch', physicianRoute, {
            ...profile,
            isActive: false,
            expectedVersion: current.version,
          })
          .expect(200);
      const companion =
        mode === 0
          ? () => publish(prepared.version)
          : mode === 1
            ? () =>
                a
                  .send('patch', path, {
                    ...assignment,
                    capacity: 2,
                    expectedVersion: prepared.version,
                    reasonCode,
                  })
                  .expect(200)
            : () =>
                a
                  .send('patch', physicianRoute, {
                    ...profile,
                    isActive: true,
                    expectedVersion: current.version + 1,
                  })
                  .expect(200);
      const [first, second] = index % 2 === 0 ? [companion, block] : [block, companion];
      await holder.query('BEGIN');
      let publications: Awaited<ReturnType<typeof publish>>[] = [];
      try {
        await holder.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
        const one = first!().then((reply) => reply);
        let two: typeof one | undefined;
        try {
          await waitForBlockedTransactions(observer, pid, 1);
          two = second!().then((reply) => reply);
          await waitForBlockedTransactions(observer, pid, 2);
        } finally {
          await holder.query('ROLLBACK');
          publications = await Promise.all(two ? [one, two] : [one]);
        }
      } finally {
        await holder.query('ROLLBACK');
      }
      const previousBlock = publications.find((reply) => reply.status === 201)?.body;
      const changed = publications.find((reply) => reply.status === 200)?.body;
      const published =
        mode === 0 ? changed : mode === 1 ? (await publish(changed.version)).body : beforeRace;
      const extra = (
        await a
          .send('post', base + '/exceptions', {
            ...target,
            targetType: 'PHYSICIAN',
            targetId: physician.id,
          })
          .expect(201)
      ).body;
      const url = '/scheduling/availability?date=' + window.date;
      expect((await patient.get(url).expect(200)).body.total).toBe(mode === 2 ? 0 : 1);
      expect(
        await prisma.slotSuppression.count({ where: { slot: { scheduleId: prepared.id } } }),
      ).toBe(mode === 2 ? 2 : 1);
      expect(await prisma.scheduleOccupancy.count({ where: { scheduleId: prepared.id } })).toBe(1);
      await b
        .send('post', base + '/exceptions/' + previousBlock.id + '/end', { reasonCode })
        .expect(200);
      const resume = { expectedVersion: published.version, reasonCode };
      if (mode !== 2) await a.send('post', path + '/resume', resume).expect(409);
      await b.send('post', base + '/exceptions/' + extra.id + '/end', { reasonCode }).expect(200);
      expect((await patient.get(url).expect(200)).body.total).toBe(mode === 2 ? 0 : 1);
      await a.send('post', path + '/resume', resume).expect(200);
      expect((await patient.get(url).expect(200)).body.total).toBe(2);
    }
    await app.drainBackgroundWork();
  } finally {
    await f.dispose();
  }
}, 45_000);
