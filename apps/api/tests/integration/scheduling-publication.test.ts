import { randomUUID } from 'node:crypto';
import request from 'supertest';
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

it('enforces capacity and policy boundaries, preserves slot identity and reopens only by express action', async () => {
  const f = await createSchedulingTestDatabase();
  const clock = schedulingClock('2026-12-01T12:00:00Z');
  const base = '/admin/scheduling',
    schedules = base + '/schedules';
  try {
    f.deploy();
    const prisma = f.db.prisma;
    await seedSyntheticData(prisma);
    await prisma.schedulingPolicyRevision.updateMany({
      data: { effectiveFrom: new Date('2026-11-30T00:00:00Z') },
    });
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
    const operations = new Set<string>();
    const sender = await schedulingActor(app, 'ADMISION_HRA', undefined, operations);
    const admin = await schedulingActor(app, 'ADMIN_SEGURIDAD', undefined, operations);
    const patient = await schedulingActor(app, 'PACIENTE', undefined, operations);
    const first = await admin.get(base + '/policy').expect(200);
    const prep = await sender.get(base + '/policy?view=preparation&date=2026-12-01').expect(200);
    expect(prep.body).toMatchObject({
      version: first.body.version,
      override: null,
      slotMinutes: 20,
    });
    expect(prep.body).not.toHaveProperty('overrides');
    await sender.get(base + '/policy').expect(403);
    await patient.get(base + '/policy?view=preparation&date=2026-12-01').expect(403);
    const { id, version, effectiveFrom, ...configuration } = first.body;
    expect(id).toBeTruthy();
    expect(effectiveFrom).toBeTruthy();
    const shrink = {
      ...configuration,
      shifts: configuration.shifts.map((shift: { code: string }) =>
        shift.code === 'AM' ? { ...shift, maxCapacity: 3 } : shift,
      ),
      expectedVersion: version,
      reasonCode: 'DEMO_CONFIGURATION',
    };
    await sender.send('put', base + '/policy', shrink).expect(403);
    await admin.send('put', base + '/policy', shrink).expect(200);
    const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
    const physician = (
      await sender
        .send('post', base + '/physicians', {
          code: 'MED-SYN-FLOW',
          displayName: 'Médico sintético de flujo',
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    expect((await sender.get(base + '/physicians').expect(200)).body.items).toContainEqual(
      physician,
    );
    const date = '2026-12-01';
    const hours = { date, startLocal: '08:00', endLocal: '12:00' };
    await sender
      .send('put', base + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        windows: [hours],
        reasonCode: 'SCHEDULE_CORRECTION',
      })
      .expect(200);
    const assignment = {
      date,
      shiftCode: 'AM',
      physicianId: physician.id,
      specialtyId: room.specialtyId,
      roomId: room.id,
    };
    const [a, b] = await Promise.all([
      sender.send('post', schedules, {
        ...assignment,
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: 2,
      }),
      (await schedulingActor(app, 'ADMISION_HRA')).send('post', schedules, {
        ...assignment,
        startLocal: '09:00',
        endLocal: '10:00',
        capacity: 2,
      }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const created = a.status === 201 ? a.body : b.body;
    expect((await sender.get(schedules).expect(200)).body.items).toContainEqual(created);
    const route = schedules + '/' + created.id;
    const reasonCode = 'SCHEDULE_CORRECTION';
    const query = '/scheduling/availability?date=' + date + '&physicianId=' + physician.id;
    const preSession = await schedulingActor(app, 'ADMISION_HRA', 'MFA_PENDING');
    const expiring = await schedulingActor(app, 'PACIENTE');
    await prisma.session.updateMany({
      where: { accountId: expiring.account.id },
      data: { idleExpiresAt: clock.now() },
    });
    await preSession.get(query).expect(401);
    await expiring.get(query).expect(401);
    await request(app.app)
      .get('/api/v1' + query)
      .expect(401);
    const before = await patient.get(query).expect(200);
    expect(before.body.total).toBe(0);
    const published = await sender
      .send('post', route + '/publish', { expectedVersion: created.version, reasonCode })
      .expect(200);
    const full = await patient.get(query).expect(200);
    expect(full.body.total).toBe(2);
    expect(full.body.items).toHaveLength(2);
    const one = await patient.get(query + '&limit=1').expect(200);
    const two = await patient
      .get(query + '&limit=1&cursor=' + encodeURIComponent(one.body.nextCursor))
      .expect(200);
    expect(two.body.total).toBe(2);
    expect([one.body.items[0].id, two.body.items[0].id]).toEqual(
      full.body.items.map((slot: { id: string }) => slot.id),
    );
    await patient
      .get('/scheduling/availability?cursor=' + encodeURIComponent(one.body.nextCursor))
      .expect(400);

    const exceptionPath = base + '/exceptions';
    const block = await sender
      .send('post', exceptionPath, {
        targetType: 'SCHEDULE',
        targetId: created.id,
        date,
        startLocal: created.startLocal,
        endLocal: created.startLocal === '08:00' ? '08:20' : '09:20',
        reasonCode: 'ABSENCE',
      })
      .expect(201);
    expect((await sender.get(exceptionPath).expect(200)).body.items).toHaveLength(1);
    expect((await patient.get(query).expect(200)).body.total).toBe(1);
    await sender
      .send('post', exceptionPath + '/' + block.body.id + '/end', { reasonCode })
      .expect(200);
    expect((await sender.get(exceptionPath).expect(200)).body.items).toHaveLength(1);
    expect((await patient.get(query).expect(200)).body.total).toBe(1);
    const resumed = await sender
      .send('post', route + '/resume', { expectedVersion: published.body.version, reasonCode })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.items).toEqual(full.body.items);

    const withdrawn = await sender
      .send('post', route + '/withdraw', { expectedVersion: resumed.body.version, reasonCode })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    const edited = await sender
      .send('patch', route, {
        ...assignment,
        startLocal: created.startLocal,
        endLocal: created.endLocal,
        expectedVersion: withdrawn.body.version,
        capacity: 1,
        reasonCode: 'CAPACITY_ADJUSTMENT',
      })
      .expect(200);
    await sender
      .send('post', route + '/publish', { expectedVersion: edited.body.version, reasonCode })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.items[0].id).toBe(full.body.items[0].id);
    const event = await prisma.securityAuditLog.findFirstOrThrow({
      where: { action: 'SCHEDULE_CAPACITY_UPDATED', targetId: created.id },
    });
    const detail = await admin.get(base + '/audit/' + event.id).expect(200);
    expect(detail.body).toMatchObject({
      capacityBefore: 2,
      capacityAfter: 1,
      correlationId: event.correlationId,
    });
    await sender.get(base + '/audit/' + randomUUID()).expect(403);
    expect(detail.body.actorAccountId).toBe(sender.account.id);
    expect(detail.body.reasonCode).toBe('CAPACITY_ADJUSTMENT');

    const independent = await schedulingActor(app, 'ADMISION_HRA');
    const retryKey = 'scheduling-audit-replay';
    const retryBody = { ...assignment, startLocal: '10:00', endLocal: '11:00', capacity: 1 };
    await independent.send('post', schedules, retryBody, retryKey).expect(201);
    await independent.send('post', schedules, { ...retryBody, capacity: 2 }, retryKey).expect(409);
    await prisma.accountRole.deleteMany({ where: { accountId: independent.account.id } });
    await independent.send('post', schedules, retryBody, retryKey).expect(403);
    // A published slot cannot reappear automatically after a dependent catalog changes.
    const locker = await f.connect();
    const observer = await f.connect();
    let deactivating: Promise<unknown> | undefined;
    const roomRoute = '/admin/consultation-rooms/' + room.id;
    const injector = await f.connect();
    await injector.query(`
      CREATE FUNCTION reject_catalog_suppression_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic suppression rejection'; END $$;
      CREATE TRIGGER reject_catalog_suppression_test BEFORE INSERT ON slot_suppressions
      FOR EACH ROW EXECUTE FUNCTION reject_catalog_suppression_test();
    `);
    const failedCatalog = await admin.send('post', roomRoute + '/deactivate', {}).expect(500);
    expect(
      (await prisma.consultationRoom.findUniqueOrThrow({ where: { id: room.id } })).isActive,
    ).toBe(true);
    expect((await patient.get(query).expect(200)).body.total).toBe(1);
    expect(
      await prisma.securityAuditLog.count({
        where: {
          correlationId: failedCatalog.headers['x-correlation-id'],
          outcome: 'SUCCESS',
        },
      }),
    ).toBe(0);
    await injector.query('DROP TRIGGER reject_catalog_suppression_test ON slot_suppressions');
    await locker.query('BEGIN');
    try {
      const holder = (await locker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
        .rows[0]!.pid;
      await locker.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
      const started = performance.now();
      deactivating = admin
        .send('post', roomRoute + '/deactivate', {})
        .expect(200)
        .then((reply) => reply);
      await waitForBlockedTransactions(observer, holder, 1);
      console.info(
        'Observed scheduling singleton wait (ms):',
        Math.round(performance.now() - started),
      );
      expect((await patient.get(query).expect(200)).body.total).toBe(1);
    } finally {
      await locker.query('ROLLBACK');
      await deactivating;
    }
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    await admin.send('post', roomRoute + '/reactivate', {}).expect(200);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);

    const publishedAgain = (await sender.get(schedules).expect(200)).body.items.find(
      (row: { id: string }) => row.id === created.id,
    );
    await sender
      .send('post', route + '/resume', { expectedVersion: publishedAgain.version, reasonCode })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.total).toBe(1);

    const physicianRoute = base + '/physicians/' + physician.id;
    const profile = {
      code: physician.code,
      displayName: physician.displayName,
      specialtyIds: physician.specialtyIds,
      reasonCode,
    };
    const currentProfile = await prisma.physician.findUniqueOrThrow({
      where: { id: physician.id },
    });
    const deactivated = await sender
      .send('patch', physicianRoute, {
        ...profile,
        isActive: false,
        expectedVersion: currentProfile.version,
      })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    const reactivated = await sender
      .send('patch', physicianRoute, {
        ...profile,
        isActive: true,
        expectedVersion: deactivated.body.version,
      })
      .expect(200);
    expect(reactivated.body.id).toBe(physician.id);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    const currentPublication = await prisma.schedule.findUniqueOrThrow({
      where: { id: created.id },
    });
    await sender
      .send('post', route + '/resume', { expectedVersion: currentPublication.version, reasonCode })
      .expect(200);
    const expires = '2026-12-01T12:10:00.000Z';
    clock.set('2026-12-01T12:05:00.000Z');
    const finite = await admin
      .send('put', base + '/policy', {
        ...shrink,
        expectedVersion: version + 1,
        effectiveUntil: expires,
      })
      .expect(200);
    expect((await patient.get(query).expect(200)).body.total).toBe(1);
    clock.set(expires);
    await sender.get(base + '/policy?view=preparation&date=' + date).expect(503);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    const renewed = await admin
      .send('put', base + '/policy', { ...shrink, expectedVersion: finite.body.version })
      .expect(200);
    await seedSyntheticData(prisma);
    expect((await admin.get(base + '/policy').expect(200)).body).toEqual(renewed.body);
    expect((await patient.get(query).expect(200)).body.total).toBe(0);
    await injector.query(`
      CREATE FUNCTION reject_scheduling_success_test() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.action IN ('SCHEDULE_WITHDRAWN','SCHEDULE_CAPACITY_UPDATED') AND NEW.outcome='SUCCESS' THEN
          RAISE EXCEPTION 'synthetic audit rejection';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER reject_scheduling_success_test BEFORE INSERT ON security_audit_logs
      FOR EACH ROW EXECUTE FUNCTION reject_scheduling_success_test();
    `);
    const current = await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } });
    const rolledBack = await sender
      .send('post', route + '/withdraw', { expectedVersion: current.version, reasonCode })
      .expect(500);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: created.id } })).toEqual(current);
    expect(await prisma.scheduleOccupancy.count({ where: { scheduleId: created.id } })).toBe(1);
    expect(
      await prisma.securityAuditLog.findFirst({
        where: {
          correlationId: rolledBack.headers['x-correlation-id'],
          action: 'SCHEDULE_WITHDRAWN',
          targetId: created.id,
          outcome: 'FAILED',
        },
      }),
    ).not.toBeNull();
    const editable = await prisma.schedule.findFirstOrThrow({ where: { id: { not: created.id } } });
    const beforeRollback = await prisma.scheduleRevision.count({
      where: { scheduleId: editable.id },
    });
    const failedCapacity = await sender
      .send('patch', schedules + '/' + editable.id, {
        ...assignment,
        startLocal: '10:00',
        endLocal: '11:00',
        capacity: 2,
        expectedVersion: editable.version,
        reasonCode: 'CAPACITY_ADJUSTMENT',
      })
      .expect(500);
    expect(await prisma.schedule.findUniqueOrThrow({ where: { id: editable.id } })).toEqual(
      editable,
    );
    expect(await prisma.scheduleRevision.count({ where: { scheduleId: editable.id } })).toBe(
      beforeRollback,
    );
    expect(
      await prisma.securityAuditLog.findFirst({
        where: {
          correlationId: failedCapacity.headers['x-correlation-id'],
          action: 'SCHEDULE_CAPACITY_UPDATED',
          outcome: 'FAILED',
        },
      }),
    ).not.toBeNull();
    expect(operations.size).toBe(17);
    await app.drainBackgroundWork();
  } finally {
    await f.dispose();
  }
}, 30_000);
