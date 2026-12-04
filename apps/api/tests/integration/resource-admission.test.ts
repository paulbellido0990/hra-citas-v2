import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { createReadinessProbe } from '../../src/shared/observability/readiness.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { AuditAction, AuditOutcome } from '../../src/generated/prisma/client.js';
import {
  PostgresAbuseProtectionStore,
  buildAbusePoliciesFromEnv,
} from '../../src/shared/security/abuse-protection.js';
import { parseEnv } from '../../src/config/env.js';

const admissionPath = '../../src/shared/db/' + 'resource-admission.js';
const prismaPath = '../../src/shared/db/' + 'prisma.js';
const limits = { foreground: 17, background: 1, report: 4, independent: 1, readiness: 1 } as const;

it('bounds HTTP admission to 256 active / 128 waiting / 100ms and retains ownership until cleanup', async () => {
  const { ResourceAdmission } = await import(admissionPath);
  const resources = new ResourceAdmission({ runId: randomUUID(), instanceId: randomUUID() });
  const active = await Promise.all(Array.from({ length: 256 }, () => resources.acquireHttp()));
  const started = performance.now();
  const waiting = Array.from({ length: 128 }, () =>
    resources.acquireHttp().then(
      (token: unknown) => ({ ok: true, token }),
      () => ({ ok: false, token: null }),
    ),
  );
  expect(resources.snapshot().http).toMatchObject({ active: 256, waiting: 128 });
  await expect(resources.acquireHttp()).rejects.toThrow();
  expect((await Promise.all(waiting)).every((result) => !result.ok)).toBe(true);
  expect(performance.now() - started).toBeLessThan(200);
  for (const token of active) token.finish();
  expect(resources.snapshot().http).toMatchObject({ active: 0, waiting: 0 });
});

it('partitions two real pools as 17+1+4+1+1, measures server connections and never opens an escape pool', async () => {
  const { ResourceAdmission } = await import(admissionPath);
  expect(ResourceAdmission).toBeDefined();
  const { createDatabaseContext } = await import(prismaPath);
  await withSpec009GenerationDatabase(async (f) => {
    const instances = [randomUUID(), randomUUID()];
    const dbs = instances.map((instanceId) =>
      createDatabaseContext(f.connection, { resources: { runId: f.runId, instanceId } }),
    );
    const held: PoolClient[] = [];
    try {
      for (const db of dbs) {
        expect((db.pool as Pool & { options: { max: number } }).options.max).toBe(24);
        for (const [kind, count] of Object.entries(limits)) {
          const clients = await Promise.all(
            Array.from({ length: count }, () => db.resources.scope(kind, () => db.pool.connect())),
          );
          held.push(...clients);
          expect(db.resources.snapshot().sql[kind]).toBe(count);
        }
        expect(db.pool.totalCount).toBe(24);
        const started = performance.now();
        await expect(
          db.resources.scope('foreground', () => db.pool.connect(), {
            deadline: performance.now() + 100,
          }),
        ).rejects.toThrow();
        expect(performance.now() - started).toBeLessThan(250);
        expect(db.pool.totalCount).toBe(24);
      }
      const observed = await f.client.query(
        `SELECT application_name,count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() GROUP BY application_name`,
      );
      for (const instanceId of instances)
        expect(
          observed.rows.find((row) => row.application_name === `spec009-pool:${instanceId}`)?.count,
        ).toBe(24);
      expect(
        (await f.client.query("SELECT current_setting('max_connections')::int AS maximum")).rows[0]
          .maximum,
      ).toBe(80);
      expect(
        (await f.client.query('SELECT count(*)::int AS count FROM pg_stat_activity')).rows[0].count,
      ).toBeLessThanOrEqual(80);
    } finally {
      for (const client of held) client.release();
      await Promise.all(dbs.map((db) => db.disconnect()));
    }
  });
}, 120000);

it('uses foreground for antiabuse, A for independent denial audit and the reserved readiness class without nested permits', async () => {
  await import(admissionPath);
  const { createDatabaseContext } = await import(prismaPath);
  await withSpec009GenerationDatabase(
    async (f) => {
      await f.migrate(false);
      const db = createDatabaseContext(f.connection, {
        resources: { runId: f.runId, instanceId: randomUUID() },
      });
      const audit = new AuditRepository(db.prisma);
      const probe = createReadinessProbe(db.pool);
      const held: PoolClient[] = [];
      try {
        // Startup is outside the measured one-second independent dispatch.
        await db.prisma.$connect();
        await db.resources.scope('foreground', () => db.prisma.$queryRawUnsafe('SELECT 1'));
        for (let i = 0; i < 17; i++)
          held.push(await db.resources.scope('foreground', () => db.pool.connect()));
        const env = parseEnv({
          NODE_ENV: 'test',
          DATABASE_URL: f.connection,
          CSRF_SECRET: 'spec009-only-synthetic-csrf-'.repeat(2),
          MFA_ENCRYPTION_KEY: 'a'.repeat(64),
          REPORT_SEAL_KEY: 'b'.repeat(64),
        });
        const limiter = new PostgresAbuseProtectionStore({
          pool: db.pool,
          auditRepository: audit,
          hmacSecret: env.CSRF_SECRET,
          policies: buildAbusePoliciesFromEnv(env),
        });
        // Admission exhaustion is a capacity error, never a fabricated abuse429.
        await expect(
          db.resources.scope(
            'foreground',
            () => limiter.isBlocked('login', 'synthetic-limit-key'),
            {
              deadline: performance.now() + 50,
            },
          ),
        ).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
        expect(db.resources.snapshot().sql.background).toBe(0);
        expect(await probe.check(new AbortController().signal)).toBe(true);
        const saved = await audit.recordNonSuccessIndependent({
          action: AuditAction.AUTHORIZATION_DENIED,
          targetResource: 'session',
          outcome: AuditOutcome.DENIED,
          reasonCode: 'UNAUTHENTICATED',
          correlationId: randomUUID(),
        });
        expect(saved.actorAccountId).toBeNull();
        expect(saved.outcome).toBe('DENIED');
        expect(db.resources.snapshot().sql.independent).toBe(0);
        expect(db.resources.snapshot().sql.foreground).toBe(17);
        for (const client of held.splice(0)) client.release();
        const created = createApp({ env, db, logger: createLogger({ level: 'silent' }) });
        const original = created.services.sessionService.validateSession.bind(
          created.services.sessionService,
        );
        const observedKinds: (string | undefined)[] = [];
        const sessionSpy = vi
          .spyOn(created.services.sessionService, 'validateSession')
          .mockImplementation((input) => {
            observedKinds.push(db.resources.current()?.kind);
            return original(input);
          });
        const server = createServer(created.app);
        try {
          const target = f.httpTarget;
          if (!target || target.runId !== f.runId || target.host !== '127.0.0.1')
            throw new Error('Exclusive HTTP target required');
          await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(target.port, target.host, resolve);
          });
          const response = await request(`http://${target.host}:${target.port}`)
            .get('/api/v1/catalogs/specialties')
            .set(
              'Cookie',
              created.services.authzDeps.sessionCookieName + '=spec009-synthetic-unknown-session',
            );
          expect(response.status).toBe(401);
          expect(response.body.code).toBe('UNAUTHENTICATED');
          expect(observedKinds.length).toBeGreaterThan(0);
          expect(observedKinds.every((kind) => kind === 'foreground')).toBe(true);
        } finally {
          if (server.listening)
            await new Promise<void>((resolve, reject) => {
              server.close((error) => (error ? reject(error) : resolve()));
              server.closeAllConnections();
            });
          sessionSpy.mockRestore();
          await created.drainBackgroundWork();
        }
      } finally {
        for (const client of held) client.release();
        await probe.close();
        await db.disconnect();
      }
    },
    { http: true },
  );
}, 120000);

it('uses one WorkToken for an actual Prisma transaction and retains SQL/HTTP permits after local discard until independent remote proof', async () => {
  await import(admissionPath);
  const { createDatabaseContext } = await import(prismaPath);
  await withSpec009GenerationDatabase(async (f) => {
    let allowProof = false;
    const db = createDatabaseContext(f.connection, {
      resources: {
        runId: f.runId,
        instanceId: randomUUID(),
        verifyClosed: async (identity: {
          pid: number;
          backendStart: string;
          applicationName: string;
        }) => {
          if (!allowProof) return false;
          const result = await f.client.query(
            'SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2::timestamptz AND application_name=$3',
            [identity.pid, identity.backendStart, identity.applicationName],
          );
          return result.rowCount === 0;
        },
      },
    });
    try {
      await db.resources.scope('foreground', () =>
        db.prisma.$transaction(
          async (tx: { $queryRawUnsafe: (text: string) => Promise<unknown> }) => {
            await tx.$queryRawUnsafe('SELECT 1');
            expect(db.resources.snapshot().sql.foreground).toBe(1);
            await tx.$queryRawUnsafe('SELECT 2');
            expect(db.resources.snapshot().sql.foreground).toBe(1);
          },
        ),
      );
      expect(db.resources.snapshot().sql.foreground).toBe(0);
      const http = await db.resources.acquireHttp();
      const client: PoolClient = await db.resources.withHttp(http, () =>
        db.resources.scope('foreground', () => db.pool.connect()),
      );
      const identity = db.resources.identityOf(client);
      expect(identity.pid).toBeGreaterThan(0);
      expect(identity.backendStart).toBeTruthy();
      const ended = new Promise<void>((resolve) => client.once('end', resolve));
      client.on('error', () => {});
      client.release(true);
      http.finish();
      await ended;
      expect(db.resources.snapshot().sql.foreground).toBe(1);
      expect(db.resources.snapshot().http.active).toBe(1);
      expect(db.resources.snapshot().pendingCleanup).toBe(1);
      allowProof = true;
      const deadline = performance.now() + 1000;
      while (db.resources.snapshot().pendingCleanup > 0) {
        if (performance.now() > deadline) throw new Error('Remote backend closure barrier absent');
        await db.resources.reconcilePending();
      }
      expect(db.resources.snapshot().sql.foreground).toBe(0);
      expect(db.resources.snapshot().http.active).toBe(0);
    } finally {
      await db.disconnect();
    }
  });
}, 120000);

it('retains a timed out real checkout through its late arrival and independent full backend closure proof', async () => {
  const { createDatabaseContext } = await import(prismaPath);
  await withSpec009GenerationDatabase(async (f) => {
    let allowProof = false;
    const db = createDatabaseContext(f.connection, {
      resources: {
        runId: f.runId,
        instanceId: randomUUID(),
        verifyClosed: async (identity: {
          pid: number;
          backendStart: string;
          applicationName: string;
        }) => {
          if (!allowProof) return false;
          return (
            (
              await f.client.query(
                'SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2::timestamptz AND application_name=$3',
                [identity.pid, identity.backendStart, identity.applicationName],
              )
            ).rowCount === 0
          );
        },
      },
    });
    let releaseVerify: (() => void) | undefined;
    let physical: PoolClient | undefined;
    let reached!: () => void;
    const verifying = new Promise<void>((resolve) => {
      reached = resolve;
    });
    (
      db.pool as Pool & { options: { verify: (client: PoolClient, done: () => void) => void } }
    ).options.verify = (client, done) => {
      physical = client;
      releaseVerify = done;
      reached();
    };
    const http = await db.resources.acquireHttp();
    let businessRan = false;
    const checkout = db.resources.withHttp(http, () =>
      db.resources.scope('foreground', async () => {
        const client = await db.pool.connect();
        businessRan = true;
        client.release();
      }),
    );
    const rejected = expect(checkout).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
    try {
      await verifying;
      await rejected;
      http.finish();
      expect(businessRan).toBe(false);
      expect(db.resources.snapshot()).toMatchObject({
        pendingCleanup: 1,
        http: { active: 1 },
        sql: { foreground: 1 },
      });
      const ended = new Promise<void>((resolve) => physical!.once('end', resolve));
      releaseVerify!();
      releaseVerify = undefined;
      await ended;
      expect(db.resources.snapshot().http.active).toBe(1);
      allowProof = true;
      const deadline = performance.now() + 1000;
      while (db.resources.snapshot().pendingCleanup > 0) {
        if (performance.now() > deadline) throw new Error('Late checkout closure proof absent');
        await db.resources.reconcilePending();
      }
      expect(businessRan).toBe(false);
      expect(db.resources.snapshot()).toMatchObject({
        pendingCleanup: 0,
        http: { active: 0 },
        sql: { foreground: 0 },
      });
    } finally {
      releaseVerify?.();
      http.finish();
      await db.disconnect();
    }
  });
}, 120000);

it('maps physical checkout rejection to capacity without releasing an unknown SQL lease', async () => {
  const { createDatabaseContext } = await import(prismaPath);
  const { ResourceBusy } = await import(admissionPath);
  const native = vi
    .spyOn(Pool.prototype, 'connect')
    .mockImplementation((() =>
      Promise.reject(
        new Error('Connection terminated due to connection timeout'),
      )) as typeof Pool.prototype.connect);
  const runId = randomUUID();
  const db = createDatabaseContext(
    'postgresql://synthetic:synthetic@127.0.0.1:65534/hra_test_spec009_' +
      runId.replaceAll('-', ''),
    { resources: { runId, instanceId: randomUUID() } },
  );
  try {
    await db.resources!.scope('foreground', async () => {
      await expect(db.pool.connect()).rejects.toBeInstanceOf(ResourceBusy);
      expect(db.resources!.capacityFailed()).toBe(true);
    });
    expect(db.resources!.snapshot().pendingCleanup).toBe(1);
    expect(db.resources!.snapshot().sql.foreground).toBe(1);
    expect(native).toHaveBeenCalledTimes(1);
  } finally {
    await db.disconnect();
    native.mockRestore();
  }
});

it.each(['physical-rejection', 'expired-handoff', 'identity-rejection'] as const)(
  'returns correlated no-store 503 when Prisma wraps %s session checkout failure',
  async (mode) => {
    const { createDatabaseContext } = await import(prismaPath);
    const identityRead = vi.fn(async () => {
      throw new Error('Connection terminated unexpectedly');
    });
    const client = Object.assign(new EventEmitter(), {
      connection: new EventEmitter(),
      query: identityRead,
      release: () => queueMicrotask(() => client.emit('end')),
    });
    const native = vi
      .spyOn(Pool.prototype, 'connect')
      .mockImplementation((() =>
        mode === 'identity-rejection'
          ? Promise.resolve(client as unknown as PoolClient)
          : Promise.reject(
              new Error('Connection terminated due to connection timeout'),
            )) as typeof Pool.prototype.connect);
    const runId = randomUUID(),
      url =
        'postgresql://synthetic:synthetic@127.0.0.1:65534/hra_test_spec009_' +
        runId.replaceAll('-', '');
    const db = createDatabaseContext(url, { resources: { runId, instanceId: randomUUID() } });
    const reserveOriginal = db.resources!.reserve.bind(db.resources);
    const reserve =
      mode === 'expired-handoff'
        ? vi.spyOn(db.resources!, 'reserve').mockImplementation(async () => {
            const token = await reserveOriginal();
            Object.defineProperty(token, 'deadline', { value: performance.now() - 1 });
            return token;
          })
        : undefined;
    const created = createApp({
      db,
      env: parseEnv({
        NODE_ENV: 'test',
        DATABASE_URL: url,
        CSRF_SECRET: 'synthetic-admission-only-'.repeat(2),
        MFA_ENCRYPTION_KEY: 'a'.repeat(64),
        COOKIE_SECURE: 'false',
      }),
      logger: createLogger({ level: 'silent' }),
    });
    try {
      const correlation = randomUUID();
      const response = await request(created.app)
        .get('/api/v1/auth/me')
        .set('Cookie', 'hra_sid=synthetic-session-only')
        .set('x-correlation-id', correlation);
      expect(response.status).toBe(503);
      expect(response.body.code).toBe('SERVICE_UNAVAILABLE');
      expect(response.body.correlationId).toBe(correlation);
      expect(response.headers['retry-after']).toBe('1');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(db.resources!.snapshot().pendingCleanup).toBe(mode === 'expired-handoff' ? 0 : 1);
      expect(native).toHaveBeenCalledTimes(mode === 'expired-handoff' ? 0 : 1);
    } finally {
      await created.drainBackgroundWork();
      await db.disconnect();
      reserve?.mockRestore();
      native.mockRestore();
    }
  },
);
