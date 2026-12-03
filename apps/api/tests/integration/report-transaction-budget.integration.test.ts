import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { appointmentReport } from '../../src/modules/reports/appointment-report.service.js';
import { authorizeReportAction } from '../../src/modules/reports/reports.routes.js';
import {
  createReportTransaction,
  reportDeadline,
  ReportFailure,
} from '../../src/modules/reports/report-transaction.js';
import { createReportHttpFixture } from './report-http-fixture.js';

it('executes authorization, aggregation and evidence on the same PostgreSQL backend', async () => {
  const f = await createReportHttpFixture();
  try {
    const created = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: created.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const validated = await f.app.services.sessionService.validateSession({
      rawToken: created.session,
      touchActivity: false,
    });
    if (!validated.valid) throw new Error('Expected the verified TEST session.');
    const actor = { session: validated.session };
    const correlationId = randomUUID();
    const transaction = createReportTransaction(f.db.pool);
    const paths = await transaction.run(
      actor.session.sessionId,
      new AbortController().signal,
      async (sql) => {
        const pid = async () =>
          (await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
        const initial = await pid();
        const grant = await authorizeReportAction(sql, actor, 'appointments_read');
        const authorized = await pid();
        const summary = await appointmentReport(sql, grant.establishmentId, {});
        const aggregated = await pid();
        await f.app.services.auditRepository.recordPgSuccessInTransaction(sql, {
          correlationId,
          action: 'REPORT_QUERIED',
          targetResource: 'reports',
          actorAccountId: created.id,
          metadata: {
            scope: 'reports',
            reportVariant: 'REPORT',
            reportFamily: 'appointments',
            reportCount: summary.appointments.values.visibleTotal,
          },
        });
        return [initial, authorized, aggregated, await pid()];
      },
    );
    expect(paths[0]).toBeGreaterThan(0);
    expect(new Set(paths).size).toBe(1);
    expect(
      await f.db.prisma.securityAuditLog.count({ where: { correlationId, outcome: 'SUCCESS' } }),
    ).toBe(1);
  } finally {
    await f.dispose();
  }
}, 60_000);

it('returns within budget for a saturated pool and a blocked row, then reuses the business pool', async () => {
  const f = await createReportHttpFixture();
  const leases: PoolClient[] = [];
  try {
    await f.db.pool.query('CREATE TABLE spec008_report_lock (id int PRIMARY KEY)');
    await f.db.pool.query('INSERT INTO spec008_report_lock VALUES (1)');
    const tx = createReportTransaction(f.db.pool);
    const start = () => new AbortController().signal;
    while (leases.length < f.db.pool.options.max) leases.push(await f.db.pool.connect());
    const before = performance.now();
    await expect(tx.run('saturated', start(), () => Promise.resolve(true))).rejects.toMatchObject({
      statusCode: 503,
    });
    expect(performance.now() - before).toBeLessThan(8_000);
    for (const lease of leases.splice(0)) lease.release();
    const blocker = await f.db.pool.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM spec008_report_lock FOR UPDATE');
      await expect(
        tx.run('locked', start(), (sql) =>
          sql.query('SELECT id FROM spec008_report_lock FOR UPDATE'),
        ),
      ).rejects.toMatchObject({ statusCode: 503 });
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    await expect(
      tx.run(
        'locked',
        start(),
        async (sql) => (await sql.query('SELECT id FROM spec008_report_lock FOR UPDATE')).rowCount,
      ),
    ).resolves.toBe(1);
    expect(f.db.pool.totalCount - f.db.pool.idleCount).toBe(0);
  } finally {
    for (const lease of leases) lease.release();
    await f.dispose();
  }
}, 60_000);

it('holds the admission slot until a late checkout is disposed without running SQL', async () => {
  const f = await createReportHttpFixture();
  try {
    const lease = await f.db.pool.connect();
    const release = vi.spyOn(lease, 'release');
    const query = vi.spyOn(lease, 'query');
    let resolveCheckout!: (value: PoolClient) => void;
    const late = new Promise<PoolClient>((resolve) => {
      resolveCheckout = resolve;
    });
    const connect = vi.fn(async () => late);
    const tx = createReportTransaction({ connect } as unknown as Pool);
    try {
      await expect(
        tx.run('late', new AbortController().signal, () => Promise.resolve('invalid')),
      ).rejects.toMatchObject({ statusCode: 503 });
      await expect(
        tx.run('late', new AbortController().signal, () => Promise.resolve('invalid')),
      ).rejects.toMatchObject({ statusCode: 429 });
      resolveCheckout(lease);
      await vi.waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith(true));
      expect(query).not.toHaveBeenCalled();
    } finally {
      resolveCheckout(lease);
    }
  } finally {
    await f.dispose();
  }
}, 60_000);

it.each(['40001', '40P01'] as const)(
  'rolls back before retrying SQLSTATE %s on one lease per attempt',
  async (state) => {
    const fixture = await createReportHttpFixture();
    try {
      const transaction = createReportTransaction(fixture.db.pool);
      const attempts: { pid: number; cut: string; snapshot: string }[] = [];
      const value = await transaction.run(
        'test-session',
        new AbortController().signal,
        async (sql) => {
          const first = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          const second = await sql.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          const pid = first.rows[0]!.pid;
          expect(second.rows[0]!.pid).toBe(pid);
          const snapshot = await sql.query<{ snapshot: string }>(
            'SELECT pg_current_snapshot()::text AS snapshot',
          );
          attempts.push({ pid, cut: sql.cut, snapshot: snapshot.rows[0]!.snapshot });
          if (attempts.length === 1) {
            await fixture.db.pool.query('SELECT pg_current_xact_id()');
            await sql.query(
              `DO $$ BEGIN RAISE EXCEPTION 'synthetic retry' USING ERRCODE='${state}'; END $$`,
            );
          }
          return pid;
        },
      );
      expect(attempts).toHaveLength(2);
      expect(value).toBe(attempts[1]?.pid);
      expect(attempts[1]!.cut > attempts[0]!.cut).toBe(true);
      expect(attempts[1]!.snapshot).not.toBe(attempts[0]!.snapshot);
      expect(fixture.db.pool.totalCount - fixture.db.pool.idleCount).toBe(0);
    } finally {
      await fixture.dispose();
    }
  },
  60_000,
);

it('enforces per-session admission and cancels active work without leaking the lease', async () => {
  const f = await createReportHttpFixture();
  try {
    const controller = new AbortController();
    const transaction = createReportTransaction(f.db.pool);
    let started!: (pid: number) => void;
    const observed = new Promise<number>((resolve) => {
      started = resolve;
    });
    const running = transaction.run('same-session', controller.signal, async (sql) => {
      const result = await sql.query<{ pid: number }>('SELECT pg_backend_pid() pid');
      started(result.rows[0]!.pid);
      await sql.query('SELECT pg_sleep(10)');
    });
    const completion = expect(running).rejects.toMatchObject({ statusCode: 503 });
    const pid = await observed;
    await expect(
      transaction.run('same-session', new AbortController().signal, () => Promise.resolve(true)),
    ).rejects.toMatchObject({ statusCode: 429 });
    controller.abort();
    await completion;
    await vi.waitFor(
      async () => {
        expect(
          (await f.db.pool.query('SELECT pid FROM pg_stat_activity WHERE pid=$1', [pid])).rowCount,
        ).toBe(0);
      },
      { timeout: 3000 },
    );
    await expect(
      transaction.run(
        'same-session',
        new AbortController().signal,
        async (sql) => (await sql.query('SELECT 1')).rowCount,
      ),
    ).resolves.toBe(1);
  } finally {
    await f.dispose();
  }
}, 60_000);

it('never retries an uncertain COMMIT and discards the only lease', async () => {
  const f = await createReportHttpFixture();
  try {
    const client = await f.db.pool.connect();
    const order: string[] = [];
    const release = vi.spyOn(client, 'release');
    const wrapper = {
      on: client.on.bind(client),
      once: client.once.bind(client),
      removeListener: client.removeListener.bind(client),
      release,
      query(sql: string, params?: unknown[]) {
        order.push(sql);
        if (sql === 'COMMIT') {
          return client.query(sql).then(() => {
            throw Object.assign(new Error('synthetic transport loss'), { code: 'ECONNRESET' });
          });
        }
        return client.query(sql, params);
      },
    };
    const connect = vi.fn(async () => wrapper as unknown as PoolClient);
    try {
      const transaction = createReportTransaction({ connect } as unknown as Pool);
      await expect(
        transaction.run('test-session', new AbortController().signal, (sql) =>
          sql.query('SELECT 1'),
        ),
      ).rejects.toMatchObject({ statusCode: 503 });
      expect(connect).toHaveBeenCalledTimes(1);
      expect(order.filter((sql) => sql === 'COMMIT' || sql === 'ROLLBACK')).toEqual(['COMMIT']);
      expect(release).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      if (!release.mock.calls.length) client.release(true);
    }
  } finally {
    await f.dispose();
  }
}, 60_000);

it('discards a lease if the rollback protocol fails and does not retry the original deadlock', async () => {
  const f = await createReportHttpFixture();
  try {
    const client = await f.db.pool.connect();
    const release = vi.spyOn(client, 'release');
    const wrapper = {
      on: client.on.bind(client),
      once: client.once.bind(client),
      removeListener: client.removeListener.bind(client),
      release,
      query(text: string, params?: unknown[]) {
        if (text === 'ROLLBACK') return Promise.reject(new Error('synthetic rollback loss'));
        return client.query(text, params);
      },
    };
    const connect = vi.fn(async () => wrapper as unknown as PoolClient);
    const run = createReportTransaction({ connect } as unknown as Pool).run;
    try {
      await expect(
        run('rollback-loss', new AbortController().signal, async (sql) => {
          await sql.query(
            "DO $$ BEGIN RAISE EXCEPTION 'synthetic deadlock' USING ERRCODE='40P01'; END $$",
          );
        }),
      ).rejects.toMatchObject({ statusCode: 503 });
      expect(connect).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledExactlyOnceWith(true);
      await expect(f.db.pool.query('SELECT 1')).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      if (!release.mock.calls.length) client.release(true);
    }
  } finally {
    await f.dispose();
  }
}, 60_000);

it('destroys an unconfirmed rollback at the absolute deadline and observes physical closure', async () => {
  const f = await createReportHttpFixture();
  try {
    const lease = await f.db.pool.connect();
    const pid = (await lease.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
    const release = vi.spyOn(lease, 'release');
    let rollback = false;
    const facade = {
      on: lease.on.bind(lease),
      once: lease.once.bind(lease),
      removeListener: lease.removeListener.bind(lease),
      release,
      query(text: string, params?: unknown[]) {
        if (text !== 'ROLLBACK') return lease.query(text, params);
        rollback = true;
        return new Promise(() => {
          /* simulate loss of the ROLLBACK acknowledgement */
        });
      },
    };
    const connect = vi.fn(async () => facade as unknown as PoolClient);
    try {
      const runner = createReportTransaction({ connect } as unknown as Pool);
      const started = performance.now();
      await expect(
        runner.run('blocked-rollback', new AbortController().signal, async (sql) => {
          await sql.query(
            "DO $$ BEGIN RAISE EXCEPTION 'synthetic retry' USING ERRCODE='40001'; END $$",
          );
        }),
      ).rejects.toMatchObject({ statusCode: 503 });
      expect(rollback).toBe(true);
      expect(performance.now() - started).toBeLessThan(8_500);
      expect(connect).toHaveBeenCalledTimes(1);
      expect(release).toHaveBeenCalledExactlyOnceWith(true);
      await vi.waitFor(async () => {
        expect(
          (await f.db.pool.query('SELECT pid FROM pg_stat_activity WHERE pid=$1', [pid])).rowCount,
        ).toBe(0);
      });
    } finally {
      if (!release.mock.calls.length) lease.release(true);
    }
  } finally {
    await f.dispose();
  }
}, 60_000);

it('records one correlated event for a blocked admission and a confirmed SQL timeout', async () => {
  const f = await createReportHttpFixture();
  const blocker = await f.db.pool.connect();
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const { rows } = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM digital_accounts WHERE id=$1 FOR NO KEY UPDATE', [
      actor.id,
    ]);
    const web = request(f.app.app);
    const query = (id: string) =>
      web
        .get('/api/v1/admin/reports/appointments')
        .set('Cookie', 'hra_sid=' + actor.session)
        .set('X-Correlation-Id', id);
    const catalogId = randomUUID();
    const blockedId = randomUUID();
    const timeoutId = randomUUID();
    const started = performance.now();
    const first = query(timeoutId).then((response) => response);
    await vi.waitFor(
      async () => {
        const waiting = await f.db.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
         AND $1::int=ANY(pg_blocking_pids(pid))`,
          [rows[0]!.pid],
        );
        expect(waiting.rowCount).toBe(1);
      },
      { interval: 10, timeout: 1_000 },
    );
    const catalog = await web
      .get('/api/v1/admin/reports/appointments/filters/specialty')
      .set('Cookie', 'hra_sid=' + actor.session)
      .set('X-Correlation-Id', catalogId)
      .expect('Cache-Control', 'no-store')
      .expect(503);
    expect(catalog.body).toEqual({
      code: 'REPORT_UNAVAILABLE',
      message: expect.any(String),
      correlationId: catalogId,
    });
    const blocked = await query(blockedId).expect(429).expect('Retry-After', '1');
    expect(blocked.body.correlationId).toBe(blockedId);
    const timeout = await first;
    expect(timeout.status).toBe(503);
    expect(timeout.body.correlationId).toBe(timeoutId);
    expect(timeout.body.report).toBeUndefined();
    const responseMs = Math.round(performance.now() - started);
    expect(responseMs).toBeLessThan(8_000);
    console.info('Correlated admission and timeout responses (ms)', responseMs);
    for (const [correlationId, outcome, reasonCode] of [
      [catalogId, 'BLOCKED', 'REPORT_UNAVAILABLE'],
      [blockedId, 'BLOCKED', 'REPORT_BUSY'],
      [timeoutId, 'FAILED', 'REPORT_UNAVAILABLE'],
    ]) {
      const events = await f.db.prisma.securityAuditLog.findMany({
        where: { correlationId },
        select: { actorAccountId: true, action: true, outcome: true, reasonCode: true },
      });
      expect
        .soft(events)
        .toEqual([{ actorAccountId: actor.id, action: 'REPORT_QUERIED', outcome, reasonCode }]);
    }
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await f.dispose();
  }
}, 60_000);

it('audits authorization denial, SQL failure and recovered transport without delivering a result', async () => {
  const f = await createReportHttpFixture();
  const patched = new Map<PoolClient, PoolClient['query']>();
  let fault: 'sql' | 'transport' | undefined;
  let released = 0;
  let closed!: () => void;
  const transportClosed = new Promise<void>((resolve) => {
    closed = resolve;
  });
  function intercept(client: PoolClient) {
    if (patched.has(client)) return;
    const query = client.query;
    patched.set(client, query);
    client.query = ((...args: unknown[]) => {
      if (typeof args[0] !== 'string' || !args[0].includes('WITH cohort AS MATERIALIZED') || !fault)
        return Reflect.apply(query, client, args);
      const kind = fault;
      fault = undefined;
      if (kind === 'sql') return client.query('SELECT 1/0');
      const spy = vi.spyOn(client, 'release');
      client.once('end', () => {
        released = spy.mock.calls.filter(([discard]) => discard === true).length;
        closed();
      });
      // Inject a transport error before sending the statement; PostgreSQL remains available.
      return Promise.reject(
        Object.assign(new Error('induced transport failure'), { code: 'ECONNRESET' }),
      );
    }) as PoolClient['query'];
  }
  f.db.pool.on('acquire', intercept);
  try {
    const actor = await f.createActor('ADMISION_HRA');
    const hra = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const query = (id: string) =>
      request(f.app.app)
        .get('/api/v1/admin/reports/appointments')
        .set('Cookie', 'hra_sid=' + actor.session)
        .set('X-Correlation-Id', id);
    const check = async (expected: number, action: string, outcome: string) => {
      const correlationId = randomUUID();
      const response = await query(correlationId).expect(expected);
      expect(response.body.correlationId).toBe(correlationId);
      expect(response.body.report).toBeUndefined();
      expect(response.body.exportSeal).toBeUndefined();
      const events = await f.db.prisma.securityAuditLog.findMany({
        where: { correlationId },
        select: { actorAccountId: true, action: true, outcome: true },
      });
      expect(events).toEqual([{ actorAccountId: actor.id, action, outcome }]);
    };
    await check(403, 'AUTHORIZATION_DENIED', 'DENIED');
    await f.db.prisma.reportScope.create({
      data: {
        accountId: actor.id,
        establishmentId: hra.id,
        action: 'appointments_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    fault = 'sql';
    await check(500, 'REPORT_QUERIED', 'FAILED');
    fault = 'transport';
    await check(503, 'REPORT_QUERIED', 'FAILED');
    await transportClosed;
    expect(released).toBe(1);

    const blocker = await f.db.pool.connect();
    const correlationId = randomUUID();
    try {
      await blocker.query('BEGIN');
      await blocker.query('LOCK TABLE security_audit_logs IN ACCESS EXCLUSIVE MODE');
      const started = performance.now();
      const response = await query(correlationId).expect(503);
      expect(response.body.correlationId).toBe(correlationId);
      expect(response.body.report).toBeUndefined();
      const responseMs = Math.round(performance.now() - started);
      expect(responseMs).toBeLessThan(3_000);
      console.info('Response with both audit writes blocked (ms)', responseMs);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    expect(await f.db.prisma.securityAuditLog.count({ where: { correlationId } })).toBe(0);
    await query(randomUUID()).expect(200);
    expect(f.db.pool.totalCount - f.db.pool.idleCount).toBe(0);
  } finally {
    f.db.pool.removeListener('acquire', intercept);
    for (const [client, query] of patched) client.query = query;
    await f.dispose();
  }
}, 60_000);

it('uses the original remaining budget for evidence after a disconnected lease closes', async () => {
  const f = await createReportHttpFixture();
  try {
    const tx = createReportTransaction(f.db.pool);
    const controller = new AbortController();
    const running = tx.run('late-disconnect', controller.signal, async (sql) => {
      await sql.query('SELECT pg_sleep(10)');
    });
    const failed = running.catch((error: unknown) => error);
    await vi.waitFor(async () => {
      const result = await f.db.pool.query(
        `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
         AND query='SELECT pg_sleep(10)' AND state='active'`,
      );
      expect(result.rowCount).toBe(1);
    });
    const started = performance.now();
    controller.abort();
    const failure = await failed;
    const decisionMs = Math.round(performance.now() - started);
    expect(failure).toMatchObject({ state: 'disconnected', disposition: 'discarding' });
    if (!(failure instanceof ReportFailure)) throw failure;
    await failure.cleanup;
    const closedMs = Math.round(performance.now() - started);
    await vi.waitFor(
      async () => {
        const result = await f.db.pool.query(
          `SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
         AND query='SELECT pg_sleep(10)' AND state='active'`,
        );
        expect(result.rowCount).toBe(0);
      },
      { timeout: 3_000 },
    );
    const backendMs = Math.round(performance.now() - started);
    const record = vi.fn(async () => undefined);
    await tx.recordFailure(failure, performance.now() - 1, record);
    expect(record).not.toHaveBeenCalled();
    await tx.recordFailure(failure, performance.now() + 500, record);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'FAILED',
      'REPORT_UNAVAILABLE',
    );
    expect(f.db.pool.waitingCount).toBe(0);
    expect(f.db.pool.totalCount - f.db.pool.idleCount).toBe(0);
    console.info(
      'Disconnect decision, local close and backend completion (ms)',
      decisionMs,
      closedMs,
      backendMs,
    );
  } finally {
    await f.dispose();
  }
}, 60_000);

it('charges prefilter time against the same protected request deadline', async () => {
  const f = await createReportHttpFixture();
  try {
    const tx = createReportTransaction(f.db.pool);
    const signal = new AbortController().signal;
    const started = performance.now();
    const deadline = reportDeadline();
    await tx.prefilter(signal, deadline, async (sql) => {
      await sql.query('SELECT pg_sleep(1.5)');
    });
    const failure = await tx
      .run(
        'uses-prefilter-deadline',
        signal,
        async (sql) => {
          for (let statement = 0; statement < 6; statement++)
            await sql.query('SELECT pg_sleep(1.2)');
          return 'protected result';
        },
        deadline,
      )
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ statusCode: 503 });
    const record = vi.fn(async () => undefined);
    await tx.recordFailure(failure, deadline, record);
    const elapsed = Math.round(performance.now() - started);
    expect(elapsed).toBeLessThan(8_000);
    expect(elapsed).toBeGreaterThan(6_500);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'FAILED',
      'REPORT_UNAVAILABLE',
    );
    expect(f.db.pool.waitingCount).toBe(0);
    expect(f.db.pool.totalCount - f.db.pool.idleCount).toBe(0);
    console.info('Prefilter, main attempt and failure evidence (ms)', elapsed);
  } finally {
    await f.dispose();
  }
}, 60_000);
