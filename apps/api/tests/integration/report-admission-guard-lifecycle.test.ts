import { randomUUID } from 'node:crypto';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { createReportTransaction } from '../../src/modules/reports/report-transaction.js';
const guardPath = '../../src/modules/reports/' + 'report-admission-guard.service.js';

async function until(check: () => boolean, message: string) {
  const deadline = performance.now() + 1000;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(message);
    await yieldTurn();
  }
}
async function assertNoRemainingPoolBackends(
  client: Pick<PoolClient, 'query'>,
  db: ReturnType<typeof createDatabaseContext>,
) {
  expect(db.pool.totalCount).toBe(0);
  expect(db.independent!.snapshot().active).toBe(0);
  const appName = 'spec009-pool:' + db.resources!.options.instanceId;
  const deadline = performance.now() + 1000;
  let remaining = 1;
  while (performance.now() <= deadline) {
    const reply = await client.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1',
      [appName],
    );
    remaining = reply.rows[0]?.n ?? 1;
    if (remaining === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(remaining).toBe(0);
}
async function setup(f: Parameters<Parameters<typeof withSpec009GenerationDatabase>[0]>[0]) {
  await f.migrate(false);
  await f.client.query(
    `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at) VALUES($1,'HRA-SPEC009','Synthetic HRA','Synthetic address','Synthetic contact','Synthetic hours',clock_timestamp())`,
    [f.hraId],
  );
  await f.bootstrap(f.hraId);
  const db = createDatabaseContext(f.connection, {
    resources: {
      runId: f.runId,
      instanceId: randomUUID(),
      verifyClosed: async (identity) =>
        (
          await f.client.query(
            'SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2::timestamptz AND application_name=$3',
            [identity.pid, identity.backendStart, identity.applicationName],
          )
        ).rowCount === 0,
    },
  });
  return db;
}

it('retains four original tracker entries and physical global ownership through cleanup, then releases by full CAS', async () => {
  const { ReportAdmissionGuardService } = await import(guardPath);
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
    try {
      const entries = [];
      for (let i = 0; i < 4; i++)
        entries.push(
          await guard.acquire(randomUUID(), performance.now() + 8000, new AbortController().signal),
        );
      expect(guard.snapshot().map((e: { state: string }) => e.state)).toEqual([
        'HELD',
        'HELD',
        'HELD',
        'HELD',
      ]);
      await expect(
        guard.acquire(randomUUID(), performance.now() + 8000, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'REPORT_BUSY' });
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(4);
      let release!: () => void;
      const cleanup = new Promise<void>((resolve) => {
        release = resolve;
      });
      const finishing = guard.finish(entries[0], cleanup, performance.now() + 30);
      await finishing;
      expect(guard.snapshot()[0].state).toBe('CLEANUP_PENDING');
      await expect(
        guard.acquire(randomUUID(), performance.now() + 8000, new AbortController().signal),
      ).rejects.toMatchObject({ code: 'REPORT_BUSY' });
      release();
      await until(() => guard.snapshot()[0]?.state === 'RELEASE_PENDING', 'cleanup state absent');
      await guard.repairNow();
      expect(guard.snapshot()).toHaveLength(3);
      const replacement = await guard.acquire(
        randomUUID(),
        performance.now() + 8000,
        new AbortController().signal,
      );
      const old = entries.shift();
      expect(
        (
          await f.client.query(
            'SELECT spec009_release_report_guard($1,$2::smallint,$3,$4,$5) AS released',
            [old.establishmentId, old.slot, old.token, old.ownerRunId, old.ownerInstanceId],
          )
        ).rows[0].released,
      ).toBe(false);
      await Promise.all(
        [...entries, replacement].map((e) =>
          guard.finish(e, Promise.resolve(), performance.now() + 1000),
        ),
      );
      expect(guard.snapshot()).toHaveLength(0);
    } finally {
      await guard.close();
      if (guard.snapshot().length) {
        const tokens = Object.getOwnPropertyDescriptor(db.resources, 'tokens')?.value as
          Set<{ state: string; identity?: unknown }> | undefined;
        console.info(
          'SPEC009_GUARD_CLEANUP_DIAGNOSTIC',
          JSON.stringify({
            entries: guard
              .snapshot()
              .map(
                ({
                  state,
                  initiatorClean,
                  workClean,
                  slot,
                }: {
                  state: string;
                  initiatorClean: boolean;
                  workClean: boolean;
                  slot?: number;
                }) => ({
                  state,
                  initiatorClean,
                  workClean,
                  hasSlot: slot !== undefined,
                }),
              ),
            admission: db.resources!.snapshot(),
            control: db.independent!.snapshot(),
            unknownIdentities: tokens
              ? [...tokens].filter((t) => t.state === 'CLEANUP_PENDING' && !t.identity).length
              : undefined,
          }),
        );
      }
      await db.disconnect();
    }
  });
}, 120000);

it('keeps an uncertain acquisition until its actual initiating operation and SQL cleanup finish, then repairs without rerunning work', async () => {
  const { ReportAdmissionGuardService } = await import(guardPath);
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
    const nativeConnect = db.pool.connect.bind(db.pool);
    let unblock!: () => void, committed!: () => void;
    const releaseAck = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const commitObserved = new Promise<void>((resolve) => {
      committed = resolve;
    });
    let first = true;
    const connect = vi.spyOn(db.pool, 'connect').mockImplementation(async () => {
      const client: PoolClient = await nativeConnect();
      if (first) {
        first = false;
        const nativeQuery = client.query.bind(client);
        vi.spyOn(client, 'query').mockImplementation(((text: string, params?: unknown[]) => {
          if (text === 'COMMIT')
            return nativeQuery(text).then(async (result) => {
              committed();
              await releaseAck;
              throw Object.assign(new Error('Lost commit acknowledgement'), {
                code: '08006',
                result: result.command,
              });
            });
          return nativeQuery(text, params);
        }) as typeof client.query);
      }
      return client;
    });
    try {
      const acquisition = guard.acquire(
        randomUUID(),
        performance.now() + 1000,
        new AbortController().signal,
      );
      const failed = expect(acquisition).rejects.toMatchObject({ code: 'REPORT_UNAVAILABLE' });
      await commitObserved;
      await failed;
      expect(guard.snapshot()[0].state).toBe('ACQUIRE_PENDING');
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(1);
      await guard.repairNow();
      expect(guard.snapshot()).toHaveLength(1);
      unblock();
      connect.mockRestore();
      await until(() => !db.independent!.snapshot().active, 'initiating control still active');
      await guard.repairNow();
      expect(guard.snapshot()).toHaveLength(0);
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      unblock();
      connect.mockRestore();
      await db.resources!.reconcilePending();
      await guard.close();
      await db.disconnect();
    }
  });
}, 120000);

it.each(['40001', '40P01'])(
  'keeps the same durable token through allowed %s retry and reconciles normal report cleanup under the original deadline',
  async (retryCode) => {
    await import(guardPath);
    await withSpec009GenerationDatabase(async (f) => {
      const db = await setup(f);
      const reports = createReportTransaction(db.pool);
      let attempts = 0;
      const tokens: string[] = [];
      try {
        const value = await reports.run(randomUUID(), new AbortController().signal, async (sql) => {
          const rows = await f.client.query(
            'SELECT token::text FROM report_admission_guard WHERE token IS NOT NULL',
          );
          expect(rows.rows).toHaveLength(1);
          tokens.push(rows.rows[0].token);
          attempts++;
          if (attempts === 1)
            await sql.query(
              `DO $$ BEGIN RAISE EXCEPTION 'synthetic retry' USING ERRCODE='${retryCode}'; END $$`,
            );
          return 42;
        });
        expect(value).toBe(42);
        expect(attempts).toBe(2);
        expect(new Set(tokens).size).toBe(1);
        expect(
          (
            await f.client.query(
              'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(0);
      } finally {
        await reports.close();
        await db.disconnect();
      }
    });
  },
  120000,
);

it('recovers a dead exact process incarnation only after its remote work is absent, reconstructing from durable receipts without age expiry', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const owner = await f.guardOwner('start');
    const remote = await f.connect();
    const token = owner.guardToken!;
    let stopped = false;
    try {
      await remote.query(`SELECT set_config('application_name',$1,false)`, [
        `spec009-pool:${owner.instanceId}`,
      ]);
      const identity = (
        await remote.query(
          `SELECT pid,backend_start::text AS "backendStart",application_name AS "applicationName" FROM pg_stat_activity WHERE pid=pg_backend_pid()`,
        )
      ).rows[0];
      expect(await f.proveBackendClosed(owner.instanceId, identity)).toBe(false);
      await remote.query('BEGIN');
      expect((await f.guardOwner('repair', owner.instanceId)).status).toBe('RETAINED_ALIVE');
      await f.restartGuardSupervisor();
      expect((await f.guardOwner('repair', owner.instanceId)).status).toBe('RETAINED_ALIVE');
      await f.guardOwner('stop', owner.instanceId);
      stopped = true;
      expect((await f.guardOwner('repair', owner.instanceId)).status).toBe('RETAINED_REMOTE_WORK');
      expect(await f.proveBackendClosed(owner.instanceId, identity)).toBe(false);
      expect(
        (
          await f.client.query('SELECT token::text FROM report_admission_guard WHERE token=$1', [
            token,
          ])
        ).rows,
      ).toHaveLength(1);
      await remote.end();
      expect(await f.proveBackendClosed(owner.instanceId, identity)).toBe(true);
      expect((await f.guardOwner('repair', owner.instanceId)).status).toBe('RECONCILED');
      expect(
        (await f.client.query('SELECT token FROM report_admission_guard WHERE token=$1', [token]))
          .rows,
      ).toHaveLength(0);
      expect((await f.guardOwner('repair', owner.instanceId)).status).toBe('RECONCILED');
    } finally {
      await remote.end().catch(() => {});
      if (!stopped) await f.guardOwner('stop', owner.instanceId);
      if (stopped) await f.guardOwner('repair', owner.instanceId).catch(() => {});
      await db.disconnect();
    }
  });
}, 120000);

it('retains a live API release through actual PostgreSQL unavailability and repairs after return without TTL or report SQL', async () => {
  const { ReportAdmissionGuardService } = await import(guardPath);
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
    let paused = false;
    try {
      const entry = await guard.acquire(
        randomUUID(),
        performance.now() + 8000,
        new AbortController().signal,
      );
      await f.pausePostgres(true);
      paused = true;
      await guard.finish(entry, Promise.resolve(), performance.now() + 100);
      expect(guard.snapshot()).toHaveLength(1);
      expect(guard.snapshot()[0].state).toBe('RELEASE_PENDING');
      await until(
        () => db.independent!.snapshot().suspended,
        'release did not suspend its uncertain lease',
      );
      await f.pausePostgres(false);
      paused = false;
      const deadline = performance.now() + 1000;
      while (db.resources!.snapshot().pendingCleanup > 0 || db.independent!.snapshot().active > 0) {
        if (performance.now() > deadline) throw new Error('Release cleanup remained unproven');
        await db.resources!.reconcilePending();
        await yieldTurn();
      }
      await guard.repairNow();
      expect(guard.snapshot()).toHaveLength(0);
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      if (paused) await f.pausePostgres(false);
      await db.resources!.reconcilePending();
      await guard.close();
      await db.disconnect();
    }
  });
}, 120000);

it('performs durable supervisor reconciliation before stopping PostgreSQL and keeps Stop idempotent', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    await db.disconnect();
    const owner = await f.guardOwner('start');
    expect(await f.stopAndObserve()).toBe(true);
    const { readFileSync } = await import('node:fs');
    const path = await import('node:path');
    const events = readFileSync(
      path.join(path.dirname(f.manifestPath), 'operations.ndjson'),
      'utf8',
    )
      .trim()
      .split('\n')
      .map((line) => JSON.parse(JSON.parse(line).payload));
    const proof = events.findIndex(
      (event) => event.type === 'GUARD_RUN_PROOF' && event.data.schemaPresent,
    );
    const stopped = events.findIndex((event) => event.type === 'STOPPED');
    expect(proof).toBeGreaterThanOrEqual(0);
    expect(stopped).toBeGreaterThan(proof);
    expect(
      events.some(
        (event) =>
          event.type === 'GUARD_SUPERVISOR_CHECK' &&
          event.data.instanceId === owner.instanceId &&
          event.data.status === 'RECONCILED',
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === 'EVIDENCE_PENDING')).toBe(false);
    expect(await f.stopAndObserve()).toBe(true);
  });
}, 120000);

it('retains ownership after actual report COMMIT with lost ACK until independent backend cleanup and never retries committed work', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const reports = createReportTransaction(db.pool);
    const verify = db.resources!.options.verifyClosed!;
    db.resources!.options.verifyClosed = async () => false;
    const nativeConnect = db.pool.connect.bind(db.pool);
    const connect = vi.spyOn(db.pool, 'connect').mockImplementation(async () => {
      const client: PoolClient = await nativeConnect();
      if (db.resources!.current()?.kind === 'report') {
        const nativeQuery = client.query.bind(client);
        vi.spyOn(client, 'query').mockImplementation(((text: string, params?: unknown[]) => {
          if (text === 'COMMIT')
            return nativeQuery(text).then(() => {
              throw Object.assign(new Error('Lost report COMMIT ACK'), { code: '08006' });
            });
          return nativeQuery(text, params);
        }) as typeof client.query);
      }
      return client;
    });
    let attempts = 0;
    const http = await db.resources!.acquireHttp();
    try {
      await expect(
        db.resources!.withHttp(http, () =>
          reports.run(randomUUID(), new AbortController().signal, async (sql) => {
            attempts++;
            await sql.query(
              'UPDATE cache_generations SET generation=generation+1 WHERE establishment_id=$1',
              [f.hraId],
            );
            return 42;
          }),
        ),
      ).rejects.toMatchObject({ code: 'REPORT_UNAVAILABLE', state: 'commit_uncertain' });
      http.finish();
      expect(attempts).toBe(1);
      expect(reports.guard!.snapshot()[0]!.state).toBe('CLEANUP_PENDING');
      expect(db.resources!.snapshot().http.active).toBe(1);
      expect(
        (
          await f.client.query(
            'SELECT min(generation)::text AS g FROM cache_generations WHERE establishment_id=$1',
            [f.hraId],
          )
        ).rows[0].g,
      ).toBe('2');
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(1);
      connect.mockRestore();
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      await until(
        () => reports.guard!.snapshot()[0]?.state === 'RELEASE_PENDING',
        'report cleanup not observed',
      );
      await reports.guard!.repairNow();
      expect(reports.guard!.snapshot()).toHaveLength(0);
      expect(db.resources!.snapshot().http.active).toBe(0);
      expect(attempts).toBe(1);
    } finally {
      connect.mockRestore();
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      http.finish();
      await reports.close();
      await db.disconnect();
    }
  });
}, 120000);

it('keeps a durable guard across a timed out checkout that physically arrives late without executing report SQL', async () => {
  const { ReportAdmissionGuardService } = await import(guardPath);
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
    const pool = db.pool as typeof db.pool & {
      options: { maxUses: number; verify: (client: PoolClient, done: () => void) => void };
    };
    pool.options.maxUses = 1;
    const entry = await guard.acquire(
      randomUUID(),
      performance.now() + 8000,
      new AbortController().signal,
    );
    let release!: () => void, reached!: () => void;
    const verifying = new Promise<void>((resolve) => {
      reached = resolve;
    });
    pool.options.verify = (_client, done) => {
      release = done;
      reached();
    };
    let ran = false;
    guard.startWork(entry);
    const tracked = db.resources!.track('report', async () => {
      const client = await db.pool.connect();
      ran = true;
      client.release();
    });
    const rejected = expect(tracked.result).rejects.toMatchObject({ code: 'RESOURCE_CAPACITY' });
    try {
      await verifying;
      await rejected;
      await guard.finish(entry, tracked.cleanup, performance.now() + 30);
      expect(guard.snapshot()[0].state).toBe('CLEANUP_PENDING');
      expect(ran).toBe(false);
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(1);
      release();
      pool.options.verify = (_client, done) => done();
      await tracked.cleanup;
      await until(
        () => guard.snapshot()[0]?.state === 'RELEASE_PENDING',
        'late checkout cleanup absent',
      );
      await guard.repairNow();
      expect(guard.snapshot()).toHaveLength(0);
      expect(ran).toBe(false);
    } finally {
      release?.();
      pool.options.verify = (_client, done) => done();
      await db.resources!.reconcilePending();
      await guard.close();
      await db.disconnect();
    }
  });
}, 120000);

it('preserves the original eight second deadline and one second closure reserve while an uncertain backend keeps ownership', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const reports = createReportTransaction(db.pool);
    const verify = db.resources!.options.verifyClosed!;
    db.resources!.options.verifyClosed = async () => false;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let workStarted = false;
    const started = performance.now();
    try {
      await expect(
        reports.run(randomUUID(), new AbortController().signal, async () => {
          workStarted = true;
          await blocked;
          return 42;
        }),
      ).rejects.toMatchObject({ code: 'REPORT_UNAVAILABLE', state: 'deadline' });
      const elapsed = performance.now() - started;
      expect(workStarted).toBe(true);
      expect(elapsed).toBeGreaterThanOrEqual(7000);
      expect(elapsed).toBeLessThan(8100);
      expect(reports.guard!.snapshot()[0]!.state).toBe('CLEANUP_PENDING');
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(1);
      release();
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      await until(
        () => reports.guard!.snapshot()[0]?.state === 'RELEASE_PENDING',
        'deadline cleanup not proven',
      );
      await reports.guard!.repairNow();
      expect(reports.guard!.snapshot()).toHaveLength(0);
    } finally {
      release();
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      await reports.close();
      await db.disconnect();
    }
  });
}, 120000);

it('retains prefilter HTTP work and suppresses independent failure audit until full remote cleanup is proved', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    const reports = createReportTransaction(db.pool);
    const verify = db.resources!.options.verifyClosed!;
    db.resources!.options.verifyClosed = async () => false;
    const http = await db.resources!.acquireHttp(),
      controller = new AbortController();
    const deadline = performance.now() + 4000;
    let recorded = 0;
    try {
      const pending = db.resources!.withHttp(http, () =>
        reports.prefilter(controller.signal, deadline, async (sql) =>
          sql.query('SELECT pg_sleep(10)'),
        ),
      );
      const terminal = pending.catch((error) => error);
      while (true) {
        const active = await f.client.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE application_name=$1 AND wait_event='PgSleep'`,
          [`spec009-pool:${db.resources!.options.instanceId}`],
        );
        if (active.rows[0].n === 1) break;
        if (performance.now() >= deadline) throw new Error('Prefilter did not reach SQL barrier');
        await yieldTurn();
      }
      controller.abort();
      const failure = await terminal;
      expect(failure).toMatchObject({ code: 'REPORT_UNAVAILABLE', state: 'disconnected' });
      http.finish();
      expect(db.resources!.snapshot().http.active).toBe(1);
      const record = async (sql: { query: (text: string) => Promise<unknown> }) => {
        recorded++;
        expect(db.resources!.current()?.kind).toBe('independent');
        await sql.query('SELECT 1');
      };
      await reports.recordFailure(failure, Math.min(deadline, performance.now() + 100), record);
      expect(recorded).toBe(0);
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      await failure.cleanup;
      expect(db.resources!.snapshot().http.active).toBe(0);
      await reports.recordFailure(failure, deadline, record);
      expect(recorded).toBe(1);
      expect(
        (
          await f.client.query(
            'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
          )
        ).rows[0].n,
      ).toBe(0);
    } finally {
      controller.abort();
      db.resources!.options.verifyClosed = verify;
      await db.resources!.reconcilePending();
      http.finish();
      await reports.close();
      await db.disconnect();
    }
  });
}, 120000);

it('stops with PostgreSQL unavailable, retains durable guard custody without renewing seven days, and reconciles after exact owned restart', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    const db = await setup(f);
    await db.disconnect();
    const owner = await f.guardOwner('start');
    expect(owner.guardToken).toBeTruthy();
    await f.pausePostgres(true);
    const result = await f.custodyAndResumeGuard();
    expect(result.status).toBe('RECONCILED');
    expect(result.remaining).toBe(0);
    expect(result.repeatedExpiry).toBe(result.originalExpiry);
  });
}, 120000);

it.each(['repair', 'shutdown'] as const)(
  'drains a newly eligible earlier guard after joining an in-flight %s sweep without extending its budget',
  async (mode) => {
    const { ReportAdmissionGuardService } = await import(guardPath);
    await withSpec009GenerationDatabase(async (f) => {
      const db = await setup(f),
        guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
      const entries = [];
      let releaseCleanup!: () => void, releaseControl!: () => void, entered!: () => void;
      const cleanup = new Promise<void>((resolve) => {
        releaseCleanup = resolve;
      });
      const blocked = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const proceed = new Promise<void>((resolve) => {
        releaseControl = resolve;
      });
      const native = db.pool.connect.bind(db.pool);
      let intercept = true;
      const connect = vi.spyOn(db.pool, 'connect').mockImplementation((async () => {
        const client = await native();
        const query = client.query.bind(client);
        client.query = ((...args: unknown[]) => {
          const text = typeof args[0] === 'string' ? args[0] : '';
          if (intercept && text.includes('SELECT establishment_id AS')) {
            intercept = false;
            entered();
            return proceed.then(() => Reflect.apply(query, client, args));
          }
          return Reflect.apply(query, client, args);
        }) as typeof client.query;
        return client;
      }) as typeof db.pool.connect);
      let first: Promise<void> | undefined,
        second: Promise<void> | undefined,
        closing: Promise<void> | undefined;
      try {
        for (let i = 0; i < 2; i++)
          entries.push(
            await guard.acquire(
              randomUUID(),
              performance.now() + 8000,
              new AbortController().signal,
            ),
          );
        first = guard.finish(entries[0], cleanup, performance.now() + 1000);
        second = guard.finish(entries[1], Promise.resolve(), performance.now() + 1000);
        await blocked;
        releaseCleanup();
        await until(
          () => guard.snapshot()[0]?.state === 'RELEASE_PENDING',
          'first cleanup not observed',
        );
        closing = mode === 'shutdown' ? guard.close() : guard.repairNow(performance.now() + 1000);
        releaseControl();
        await closing;
        await Promise.all([first, second]);
        expect(
          guard.snapshot(),
          'joined pass must cover a formerly skipped entry within the original deadline',
        ).toHaveLength(0);
        expect(
          (
            await f.client.query(
              'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(0);
      } finally {
        releaseCleanup();
        releaseControl();
        await Promise.allSettled([first, second, closing].filter(Boolean));
        connect.mockRestore();
        await guard.close();
        await db.disconnect();
        // Safety teardown of this causal fixture only: no report work was opened.
        // Physical absence is proved before releasing any remaining exact owner.
        await assertNoRemainingPoolBackends(f.client, db);
        for (const entry of entries)
          await f.client.query('SELECT spec009_release_report_guard($1,$2::smallint,$3,$4,$5)', [
            entry.establishmentId,
            entry.slot,
            entry.token,
            entry.ownerRunId,
            entry.ownerInstanceId,
          ]);
      }
    });
  },
  120000,
);

it.each(['repair', 'shutdown'] as const)(
  'waits for a timed-out release cleanup within the original %s deadline before retrying full CAS without releasing uncertainty',
  async (mode) => {
    const { ReportAdmissionGuardService } = await import(guardPath);
    await withSpec009GenerationDatabase(async (f) => {
      const db = await setup(f);
      const guard = new ReportAdmissionGuardService(db.pool, db.resources, db.independent);
      let entered!: () => void;
      let unblock!: () => void;
      const blocked = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const releaseAborted = new Promise<void>((resolve) => {
        unblock = resolve;
      });
      const nativeConnect = db.pool.connect.bind(db.pool);
      let intercept = true;
      const connect = vi.spyOn(db.pool, 'connect').mockImplementation((async () => {
        const client = await nativeConnect();
        const query = client.query.bind(client);
        client.query = ((...args: unknown[]) => {
          const text = typeof args[0] === 'string' ? args[0] : '';
          if (intercept && text.includes('SELECT establishment_id AS')) {
            intercept = false;
            entered();
            return releaseAborted.then(() => Reflect.apply(query, client, args));
          }
          return Reflect.apply(query, client, args);
        }) as typeof client.query;
        return client;
      }) as typeof db.pool.connect);
      let entry:
        | {
            establishmentId: string;
            slot: number;
            token: string;
            ownerRunId: string;
            ownerInstanceId: string;
          }
        | undefined;
      try {
        entry = await guard.acquire(
          randomUUID(),
          performance.now() + 8000,
          new AbortController().signal,
        );
        // First release attempt times out while its SQL control transaction is still
        // cleaning up in IndependentChannel (entries['R'] retains the rejected entry).
        await guard.finish(entry, Promise.resolve(), performance.now() + 50);
        await blocked;
        await until(() => db.independent!.snapshot().suspended, 'suspended control absent');
        expect(guard.snapshot()).toHaveLength(1);
        expect(guard.snapshot()[0].state).toBe('RELEASE_PENDING');

        // A short-budget repair that expires while cleanup is still unproved must
        // retain durable ownership without renewing the deadline.
        await guard.repairNow(performance.now() + 40);
        expect(guard.snapshot()).toHaveLength(1);
        expect(
          (
            await f.client.query(
              'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(1);

        // Now start repair/shutdown while the stale timed-out R entry is still
        // pending cleanup, then allow the stale cleanup to finish within budget.
        const second =
          mode === 'shutdown' ? guard.close() : guard.repairNow(performance.now() + 1000);
        setTimeout(() => unblock(), 30);
        await second;

        expect(
          guard.snapshot(),
          'must wait for stale release cleanup within budget and release by full CAS',
        ).toHaveLength(0);
        expect(
          (
            await f.client.query(
              'SELECT count(*)::int AS n FROM report_admission_guard WHERE token IS NOT NULL',
            )
          ).rows[0].n,
        ).toBe(0);
      } finally {
        unblock();
        connect.mockRestore();
        await db.resources!.reconcilePending();
        await guard.close();
        await db.disconnect();
        await assertNoRemainingPoolBackends(f.client, db);
        if (entry)
          await f.client.query('SELECT spec009_release_report_guard($1,$2::smallint,$3,$4,$5)', [
            entry.establishmentId,
            entry.slot,
            entry.token,
            entry.ownerRunId,
            entry.ownerInstanceId,
          ]);
      }
    });
  },
  120000,
);
