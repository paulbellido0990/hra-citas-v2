import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import * as csvBuilder from '../../src/modules/reports/report-csv.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { createReportHttpFixture } from './report-http-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';

it.each(['appointments', 'referrals'])(
  'audits early %s export rejections once',
  async (family) => {
    const fixture = await createReportHttpFixture();
    try {
      const actor = await fixture.createActor('ADMISION_HRA');
      const endpoint = '/api/v1/admin/reports/' + family + '/export';
      const cases = [
        { body: '{', status: 400, code: 'INVALID_JSON', action: 'REPORT_EXPORTED', actor: null },
        {
          body: JSON.stringify({ seal: 'a'.repeat(42_000) }),
          status: 413,
          code: 'PAYLOAD_TOO_LARGE',
          action: 'REPORT_EXPORTED',
          actor: null,
        },
        {
          body: '{}',
          status: 403,
          code: 'CSRF_FORBIDDEN',
          action: 'AUTHORIZATION_DENIED',
          actor: actor.id,
        },
        {
          body: '{}',
          status: 403,
          code: 'CSRF_FORBIDDEN',
          action: 'AUTHORIZATION_DENIED',
          actor: null,
          expireSession: true,
        },
      ];
      for (const rejected of cases) {
        if (rejected.expireSession)
          await fixture.db.prisma.session.updateMany({
            where: { accountId: actor.id, status: 'ACTIVE' },
            data: { idleExpiresAt: new Date() },
          });
        const correlationId = randomUUID();
        const response = await request(fixture.app.app)
          .post(endpoint)
          .set('Cookie', 'hra_sid=' + actor.session)
          .set('Origin', schedulingOrigin)
          .set('X-Correlation-Id', correlationId)
          .type('json')
          .send(rejected.body)
          .expect(rejected.status);
        expect(response.body).toEqual({
          code: rejected.code,
          message: expect.any(String),
          correlationId,
        });
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['content-type']).toMatch(/^application\/json/);
        expect(response.headers['content-digest']).toBeUndefined();
        expect(response.headers['content-disposition']).toBeUndefined();
        expect(
          await fixture.db.prisma.securityAuditLog.findMany({
            where: { correlationId },
            select: {
              action: true,
              outcome: true,
              reasonCode: true,
              actorAccountId: true,
              metadata: true,
            },
          }),
        ).toEqual([
          {
            action: rejected.action,
            outcome: 'DENIED',
            reasonCode: rejected.code,
            actorAccountId: rejected.actor,
            metadata: { scope: 'reports' },
          },
        ]);
      }
    } finally {
      await fixture.dispose();
    }
  },
  30_000,
);

it('downloads the reviewed occupied visit after the underlying booking has been cancelled', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { admission, patient, path, app } = await publishedAppointmentFixture(f);
    const first = (await patient.get(path).expect(200)).body.items[0];
    const booking = (
      await patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: first.id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: (['appointments_read', 'appointments_export'] as const).map((action) => ({
        establishmentId: hra.id,
        accountId: admission.account.id,
        action,
        generation: randomUUID(),
        updatedAt: new Date(),
      })),
    });
    const real = createApp({
      db: f.db,
      env: { ...app.services.env, REPORT_SEAL_KEY: randomBytes(32).toString('hex') },
      logger: app.services.logger,
    });
    try {
      const session = await real.services.sessionService.createSession({
        accountId: admission.account.id,
        authLevel: 'MFA_VERIFIED',
      });
      const cookie = 'hra_sid=' + session.rawToken;
      const root = '/api/v1/admin/reports/appointments';
      const web = request.agent(real.app);
      const read = () =>
        web
          .get(root)
          .set('Cookie', cookie)
          .query({ from: '2026-12-01', to: '2026-12-01' })
          .expect(200);
      const reviewed = (await read()).body;
      expect(reviewed.report.appointments.values.states.CONFIRMED).toBe(1);
      await patient
        .send(
          'post',
          '/appointments/' + booking.appointmentId + '/cancel',
          { expectedVersion: 1, confirmed: true },
          randomUUID(),
        )
        .expect(200);
      const current = (await read()).body.report;
      expect(current.appointments.values.states.CONFIRMED).toBe(0);
      const csrf = (await web.get('/api/v1/auth/csrf-token').set('Cookie', cookie).expect(200)).body
        .csrfToken;
      const csv = await web
        .post(root + '/export')
        .set('Cookie', cookie)
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', csrf)
        .send({ seal: reviewed.exportSeal })
        .expect(200);
      const lines = csv.text.split('\r\n');
      const confirmed = lines.find((line) => line.includes(',"CONFIRMED",'));
      const cancelled = lines.find((line) => line.includes(',"CANCELLED",'));
      expect(confirmed).toContain(reviewed.report.cut);
      expect(confirmed).toMatch(/,"1","conteo"$/);
      expect(cancelled).toMatch(/,"0","conteo"$/);
      const failedId = randomUUID();
      const fault = vi.spyOn(csvBuilder, 'buildReportCsv').mockImplementationOnce(() => {
        throw new Error('Synthetic CSV encoding failure');
      });
      try {
        const failed = await web
          .post(root + '/export')
          .set('Cookie', cookie)
          .set('Origin', schedulingOrigin)
          .set('X-CSRF-Token', csrf)
          .set('X-Correlation-Id', failedId)
          .send({ seal: reviewed.exportSeal })
          .expect(500);
        expect(failed.headers['content-digest']).toBeUndefined();
        expect(
          await f.db.prisma.securityAuditLog.findMany({
            where: { correlationId: failedId },
            select: { action: true, outcome: true, actorAccountId: true },
          }),
        ).toEqual([
          { action: 'REPORT_EXPORTED', outcome: 'FAILED', actorAccountId: admission.account.id },
        ]);
      } finally {
        fault.mockRestore();
      }
      const uncertainId = randomUUID();
      const patched = new Map<PoolClient, PoolClient['query']>();
      let sentCommits = 0;
      function intercept(client: PoolClient) {
        if (patched.has(client)) return;
        const query = client.query;
        patched.set(client, query);
        let exporting = false;
        client.query = ((...args: unknown[]) => {
          if (
            Array.isArray(args[1]) &&
            args[1].includes(uncertainId) &&
            args[1].includes('REPORT_EXPORTED')
          )
            exporting = true;
          const result = Reflect.apply(query, client, args) as unknown;
          if (!exporting || args[0] !== 'COMMIT') return result;
          sentCommits++;
          return Promise.resolve(result).then(() => {
            throw Object.assign(new Error('Synthetic lost COMMIT acknowledgement'), {
              code: 'ECONNRESET',
            });
          });
        }) as PoolClient['query'];
      }
      f.db.pool.on('acquire', intercept);
      try {
        const uncertain = await web
          .post(root + '/export')
          .set('Cookie', cookie)
          .set('Origin', schedulingOrigin)
          .set('X-CSRF-Token', csrf)
          .set('X-Correlation-Id', uncertainId)
          .send({ seal: reviewed.exportSeal })
          .expect(503);
        expect(uncertain.headers['content-digest']).toBeUndefined();
        expect(sentCommits).toBe(1);
      } finally {
        f.db.pool.removeListener('acquire', intercept);
        for (const [client, query] of patched) client.query = query;
      }
      expect(
        await f.db.prisma.securityAuditLog.findMany({
          where: { correlationId: uncertainId },
          select: { action: true, outcome: true },
        }),
      ).toEqual([{ action: 'REPORT_EXPORTED', outcome: 'SUCCESS' }]);
    } finally {
      await real.drainBackgroundWork();
      await app.drainBackgroundWork();
    }
  } finally {
    await f.dispose();
  }
}, 60_000);

it('rejects different actors, sessions, versions, purpose, expiration and rotated keys', async () => {
  const f = await createReportHttpFixture();
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const stranger = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.createMany({
      data: [actor, stranger].flatMap((user) =>
        (['appointments_read', 'appointments_export'] as const).map((action) => ({
          accountId: user.id,
          establishmentId: hra.id,
          action,
          generation: randomUUID(),
          updatedAt: new Date(),
        })),
      ),
    });
    const root = '/api/v1/admin/reports/appointments';
    const cookie = (session: string) => 'hra_sid=' + session;
    const web = request(f.app.app);
    const { exportSeal } = (await web.get(root).set('Cookie', cookie(actor.session)).expect(200))
      .body;
    const message = JSON.parse(Buffer.from(exportSeal.split('.')[0], 'base64url').toString('utf8'));
    const key = Buffer.from(f.app.services.env.REPORT_SEAL_KEY!, 'hex');
    function signed(patch: object) {
      const data = Buffer.from(JSON.stringify({ ...message, ...patch }));
      return (
        data.toString('base64url') +
        '.' +
        createHmac('sha256', key).update(data).digest('base64url')
      );
    }
    async function send(app: typeof f.app.app, session: string, value: string) {
      const client = request.agent(app);
      const { csrfToken } = (
        await client.get('/api/v1/auth/csrf-token').set('Cookie', cookie(session)).expect(200)
      ).body;
      return client
        .post(root + '/export')
        .set('Cookie', cookie(session))
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', csrfToken)
        .send({ seal: value });
    }
    const replacement = await f.app.services.sessionService.createSession({
      accountId: actor.id,
      authLevel: 'MFA_VERIFIED',
    });
    for (const session of [stranger.session, replacement.rawToken]) {
      expect((await send(f.app.app, session, exportSeal)).status).toBe(409);
    }
    for (const patch of [
      { version: 2 },
      { purpose: 'PRIVATE_TEST_PURPOSE' },
      { issuedAt: message.issuedAt - 301_000, expiresAt: message.expiresAt - 301_000 },
    ]) {
      const result = await send(f.app.app, actor.session, signed(patch));
      expect(result.status).toBe(409);
      expect(result.headers['content-digest']).toBeUndefined();
    }
    const rotated = createApp({
      db: f.db,
      env: { ...f.app.services.env, REPORT_SEAL_KEY: '1'.repeat(64) },
      logger: f.app.services.logger,
    });
    try {
      expect((await send(rotated.app, actor.session, exportSeal)).status).toBe(409);
    } finally {
      await rotated.drainBackgroundWork();
    }
    expect(
      await f.db.prisma.securityAuditLog.count({
        where: { action: 'REPORT_EXPORTED', outcome: 'SUCCESS' },
      }),
    ).toBe(0);
  } finally {
    await f.dispose();
  }
}, 60_000);
