import { expect, it } from 'vitest';
import request from 'supertest';
import { parseEnv } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createSchedulingTestDatabase, schedulingClock } from './scheduling-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

const route = '/admin/scheduling/physicians';
it('creates, lists and edits physicians through live HRA authorization and rejects unsafe variants', async () => {
  const database = await createSchedulingTestDatabase();
  const clock = schedulingClock('2026-12-01T12:00:00Z');
  try {
    database.deploy();
    await seedSyntheticData(database.db.prisma);
    const created = createApp({
      db: database.db,
      clock: clock.now,
      env: parseEnv({
        ...process.env,
        DATABASE_URL: database.url,
        NODE_ENV: 'test',
        COOKIE_SECURE: 'false',
        WEB_BASE_URL: schedulingOrigin,
      }),
    });
    const admission = await schedulingActor(created, 'ADMISION_HRA');
    const security = await schedulingActor(created, 'ADMIN_SEGURIDAD');
    const pending = await schedulingActor(created, 'ADMISION_HRA', 'MFA_PENDING');
    const patient = await schedulingActor(created, 'PACIENTE');
    const specialty = await database.db.prisma.specialty.findFirstOrThrow();
    const body = {
      code: 'DEMO-MED',
      displayName: 'Médico sintético de prueba',
      specialtyIds: [specialty.id],
    };
    await patient.get(route).expect(403);
    await pending.get(route).expect(401);
    await security.send('post', route, body).expect(403);
    await request(created.app)
      .post('/api/v1' + route)
      .set('Cookie', admission.cookie)
      .set('Origin', schedulingOrigin)
      .send(body)
      .expect(403);
    const added = await admission
      .send('post', route, body, 'scheduling-fixture-create')
      .expect(201);
    const replay = await admission
      .send('post', route, body, 'scheduling-fixture-create')
      .expect(201);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body).toEqual(added.body);
    await admission.send('post', route, { ...body, code: 'demo-med' }).expect(409);
    const id = added.body.id as string;
    expect((await admission.get(route).expect(200)).body.items[0]).toMatchObject({
      id,
      version: 1,
    });
    const edited = {
      ...body,
      code: 'DEMO-UPDATED',
      displayName: 'Médico sintético editado',
      isActive: false,
      expectedVersion: 1,
      reasonCode: 'SCHEDULE_CORRECTION',
    };
    const changed = await admission.send('patch', route + '/' + id, edited).expect(200);
    expect(changed.body).toMatchObject({ id, version: 2, isActive: false, code: 'DEMO-UPDATED' });
    await admission.send('patch', route + '/' + id, edited).expect(409);
    await created.drainBackgroundWork();
  } finally {
    await database.dispose();
  }
}, 30_000);
