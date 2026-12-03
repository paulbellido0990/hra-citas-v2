import { randomUUID } from 'node:crypto';
import { Client, type Pool, type PoolClient } from 'pg';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { createReadinessProbe } from '../../src/shared/observability/readiness.js';
import { createReportHttpFixture } from './report-http-fixture.js';
import { assertNotificationTestUrl } from './notification-fixture.js';

it('reports a saturated business pool as not ready and recovers on the next probe', async () => {
  const fixture = await createReportHttpFixture();
  const leases: PoolClient[] = [];
  try {
    const web = request(fixture.app.app);
    const actor = await fixture.createActor('ADMISION_HRA');
    const correlationId = randomUUID();
    const pool = fixture.db.pool;
    await web.get('/ready').expect(200, { status: 'ready' });
    for (let i = 0; i < pool.options.max; i += 1) leases.push(await pool.connect());
    const start = performance.now();
    await web
      .get('/ready')
      .expect(503, { status: 'not_ready' })
      .expect('Cache-Control', 'no-store');
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(pool.waitingCount).toBe(0);
    const reportStarted = performance.now();
    const response = await web
      .get('/api/v1/admin/reports/appointments')
      .set('X-Correlation-Id', correlationId)
      .set('Cookie', 'hra_sid=' + actor.session)
      .expect(503);
    expect(response.body).toMatchObject({ code: 'REPORT_UNAVAILABLE', correlationId });
    expect(response.body.report).toBeUndefined();
    expect(performance.now() - reportStarted).toBeLessThan(8_000);
    // pg can remove its timed-out waiter just after the HTTP deadline handler responds.
    await vi.waitFor(() => expect(pool.waitingCount).toBe(0), { timeout: 1_000 });
    await web.get('/health').expect(200, { status: 'ok', service: 'hra-citas-v2-api' });
    for (const lease of leases.splice(0)) lease.release();
    await web.get('/ready').expect(200, { status: 'ready' });
    expect(await fixture.db.prisma.securityAuditLog.count({ where: { correlationId } })).toBe(0);
    expect(pool.totalCount - pool.idleCount).toBe(0);
  } finally {
    for (const lease of leases) lease.release();
    await fixture.dispose();
  }
}, 60_000);

it('keeps liveness during a scoped PostgreSQL outage and then reconnects', async () => {
  const fixture = await createReportHttpFixture();
  let maintenance: Client | undefined;
  let coldDb: DatabaseContext | undefined;
  let coldApp: ReturnType<typeof createApp> | undefined;
  try {
    const env = fixture.app.services.env;
    await fixture.serverEnv({ DATABASE_URL: env.DATABASE_URL });
    const target = assertNotificationTestUrl(env.DATABASE_URL);
    const name = target.pathname.slice(1);
    target.pathname = '/postgres';
    maintenance = new Client({ connectionString: target.href });
    await maintenance.connect();
    const database = (coldDb = createDatabaseContext(env.DATABASE_URL));
    coldApp = createApp({ db: database, env, logger: fixture.app.services.logger });
    expect(name).toBe(fixture.name);
    const web = request(coldApp.app);
    const actor = await fixture.createActor('ADMISION_HRA');
    const establishment = await fixture.db.prisma.hraEstablishment.findFirstOrThrow();
    await fixture.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: establishment.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const correlationId = randomUUID();
    expect(database.pool.totalCount).toBe(0);
    await web.get('/ready').expect(200, { status: 'ready' });
    expect(database.pool.idleCount).toBe(1);
    // Fail before disrupting the fixture if no production handler can catch the event.
    expect(database.pool.listenerCount('error')).toBe(1);
    await maintenance.query(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS false`);
    try {
      await maintenance.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1',
        [name],
      );
      await vi.waitFor(() => expect(database.pool.totalCount).toBe(0));
      await web.get('/health').expect(200);
      const started = performance.now();
      await web.get('/ready').expect(503, { status: 'not_ready' });
      const response = await web
        .get('/api/v1/admin/reports/appointments')
        .set('X-Correlation-Id', correlationId)
        .set('Cookie', 'hra_sid=' + actor.session)
        .expect(503);
      expect(response.body).toMatchObject({ code: 'REPORT_UNAVAILABLE', correlationId });
      expect(response.body.report).toBeUndefined();
      expect(performance.now() - started).toBeLessThan(5_000);
    } finally {
      await maintenance.query(`ALTER DATABASE "${name}" ALLOW_CONNECTIONS true`);
    }
    await web.get('/ready').expect(200, { status: 'ready' });
    await web
      .get('/api/v1/admin/reports/appointments')
      .set('Cookie', 'hra_sid=' + actor.session)
      .query({ from: '2026-12-01', to: '2026-12-01' })
      .expect(200);
    expect(database.pool.waitingCount).toBe(0);
    expect(database.pool.totalCount).toBe(database.pool.idleCount);
  } finally {
    try {
      try {
        await coldApp?.drainBackgroundWork();
      } finally {
        await coldDb?.disconnect();
      }
    } finally {
      try {
        await maintenance?.end();
      } finally {
        await fixture.dispose();
      }
    }
  }
}, 60_000);

it('discards a late checkout once without running SQL and lets a subsequent probe recover', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const lease = await fixture.db.pool.connect();
    const release = vi.spyOn(lease, 'release');
    const query = vi.spyOn(lease, 'query');
    let unblock!: (value: PoolClient) => void;
    const late = new Promise<PoolClient>((resolve) => {
      unblock = resolve;
    });
    const connect = vi.fn(() => late);
    const probe = createReadinessProbe({ connect } as unknown as Pool);
    try {
      const caller = new AbortController();
      const result = probe.check(caller.signal);
      caller.abort();
      expect(await result).toBe(false);
      unblock(lease);
      await vi.waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith(true));
      expect(query).not.toHaveBeenCalled();
      expect(connect).toHaveBeenCalledTimes(1);
    } finally {
      unblock(lease);
      await probe.close();
      if (release.mock.calls.length === 0) lease.release(true);
    }
    await request(fixture.app.app).get('/ready').expect(200, { status: 'ready' });
  } finally {
    await fixture.dispose();
  }
}, 60_000);

it('shares an in-flight query and destroys its lease and PostgreSQL backend at the deadline', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const lease = await fixture.db.pool.connect();
    const pid = (await lease.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const release = vi.spyOn(lease, 'release');
    let markQueryStarted!: () => void;
    const queryStarted = new Promise<void>((resolve) => {
      markQueryStarted = resolve;
    });
    const wrapper = {
      on: lease.on.bind(lease),
      once: lease.once.bind(lease),
      removeListener: lease.removeListener.bind(lease),
      release,
      query(sql: string) {
        if (sql !== 'SELECT 1') return lease.query(sql);
        const executing = lease.query('SELECT pg_sleep(10)');
        markQueryStarted();
        return executing;
      },
    };
    const connect = vi.fn(async () => wrapper);
    const probe = createReadinessProbe({ connect } as unknown as Pool, 600);
    try {
      const first = new AbortController();
      const canceled = probe.check(first.signal);
      const remaining = probe.check(new AbortController().signal);
      await queryStarted;
      first.abort();
      expect(await canceled).toBe(false);
      expect(release).not.toHaveBeenCalled();
      expect(await remaining).toBe(false);
      expect(release).toHaveBeenCalledExactlyOnceWith(true);
      expect(connect).toHaveBeenCalledTimes(1);
      await vi.waitFor(async () => {
        const result = await fixture.db.pool.query(
          'SELECT pid FROM pg_stat_activity WHERE pid=$1',
          [pid],
        );
        expect(result.rowCount).toBe(0);
      });
    } finally {
      await probe.close();
      if (release.mock.calls.length === 0) lease.release(true);
    }
    await request(fixture.app.app).get('/ready').expect(200);
  } finally {
    await fixture.dispose();
  }
}, 60_000);
