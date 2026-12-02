import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import {
  seedSyntheticData,
  seedSyntheticReferralOrigins,
} from '../../prisma/seeds/synthetic.seed.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { hashPassword } from '../../src/shared/security/password.js';
import { generateTotpCode } from '../../src/shared/security/totp.js';
import { createAppointmentsTestDatabase, queryOne } from './appointments-fixture.js';
import { schedulingOrigin } from './scheduling-http-fixture.js';
import { assertNotificationTestUrl } from './notification-fixture.js';

export async function createReportHttpFixture() {
  const fixture = await createAppointmentsTestDatabase();
  let server: Server | undefined;
  let application: ReturnType<typeof createApp> | undefined;
  let disposed: Promise<void> | undefined;
  function dispose() {
    return (disposed ??= (async () => {
      try {
        if (server?.listening) {
          const httpServer = server;
          const closing = new Promise<void>((resolve, reject) =>
            httpServer.close((error) => (error ? reject(error) : resolve())),
          );
          httpServer.closeAllConnections();
          await closing;
        }
      } finally {
        try {
          await application?.drainBackgroundWork();
        } finally {
          await fixture.dispose();
        }
      }
    })());
  }
  try {
    const url = assertNotificationTestUrl(fixture.url);
    const client = await fixture.connect();
    const dbIdentity = await (async () => {
      try {
        return await queryOne<{ name: string; owns: boolean }>(
          client,
          `SELECT current_database() AS name, current_user = pg_get_userbyid(datdba) AS owns
          FROM pg_database WHERE datname=current_database()`,
        );
      } finally {
        await client.end();
      }
    })();
    if (dbIdentity.name !== url.pathname.slice(1) || !dbIdentity.owns)
      throw new Error('La fixture no posee la base TEST.');
    fixture.deploy();
    await seedSyntheticData(fixture.db.prisma);
    await seedSyntheticReferralOrigins(fixture.db.prisma);
    const env = parseEnv({
      ...process.env,
      DATABASE_URL: fixture.url,
      NODE_ENV: 'test',
      REPORT_SEAL_KEY: randomBytes(32).toString('hex'),
      COOKIE_SECURE: 'false',
      WEB_BASE_URL: schedulingOrigin,
    });
    const app = (application = createApp({
      db: fixture.db,
      env,
      logger: createLogger({ level: 'silent' }),
    }));
    server = app.app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing TEST binding.');
    async function createActor(role: 'ADMIN_SEGURIDAD' | 'ADMISION_HRA', verifyMfa = true) {
      const password = 'Hra-test-' + randomBytes(20).toString('hex');
      const roleRow = await fixture.db.prisma.role.findUniqueOrThrow({ where: { code: role } });
      const account = await fixture.db.prisma.digitalAccount.create({
        data: {
          email: 'spec008-' + randomUUID() + '@' + env.SYNTHETIC_EMAIL_DOMAIN,
          passwordHash: await hashPassword(password),
          status: 'ACTIVE',
          contactVerifiedAt: new Date(),
          mfaStatus: 'REQUIRED_UNCONFIGURED',
          accountRoles: { create: { roleId: roleRow.id } },
        },
      });
      const agent = request.agent(app.app);
      const csrf = async () =>
        String((await agent.get('/api/v1/auth/csrf-token').expect(200)).body.csrfToken);
      const post = async (route: string, body: object) => {
        const token = await csrf();
        return agent
          .post('/api/v1' + route)
          .set('Origin', schedulingOrigin)
          .set('X-CSRF-Token', token)
          .send(body)
          .expect(200);
      };
      let result = await post('/auth/login', { email: account.email, password });
      if (verifyMfa) {
        const enrollment = await post('/auth/mfa/enroll/start', {});
        result = await post('/auth/mfa/enroll/confirm', {
          code: generateTotpCode(enrollment.body.manualKey),
        });
      }
      const cookies = result.headers['set-cookie'] as unknown as string[];
      const session = cookies
        .find((item) => item.startsWith('hra_sid='))
        ?.split(';')[0]
        ?.slice('hra_sid='.length);
      if (!session) throw new Error('Missing TEST session cookie.');
      return { id: account.id, session };
    }
    return { name: dbIdentity.name, port: address.port, app, db: fixture.db, createActor, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
