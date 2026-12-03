import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';

const dispatcherPath = '../../src/shared/db/' + 'independent-channel.js';
const prismaPath = '../../src/shared/db/' + 'prisma.js';

it('dispatches A,R,A,C with FIFO and finite deduplicated A256/R4/C4 contexts, holding the turn until cleanup', async () => {
  const { IndependentChannel } = await import(dispatcherPath);
  let releaseFirst!: () => void;
  const firstCleanup = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let ordinal = 0;
  const dispatched: string[] = [];
  const channel = new IndependentChannel({
    execute: (work: () => Promise<unknown>) => ({
      result: work(),
      cleanup: ordinal++ === 0 ? firstCleanup : Promise.resolve(),
    }),
  });
  const job = (name: string) => async () => {
    dispatched.push(name);
    return name;
  };
  const first = channel.run('A', 'A1', job('A1'));
  const a2 = channel.run('A', 'A2', job('A2')),
    a3 = channel.run('A', 'A3', job('A3')),
    a4 = channel.run('A', 'A4', job('A4'));
  const r1 = channel.run('R', 'R1', job('R1')),
    r2 = channel.run('R', 'R2', job('R2'));
  const c1 = channel.run('C', 'C1', job('C1')),
    c2 = channel.run('C', 'C2', job('C2'));
  expect(channel.run('R', 'R1', job('must-not-run'))).toBe(r1);
  expect(dispatched).toEqual(['A1']);
  releaseFirst();
  await Promise.all([first, a2, a3, a4, r1, r2, c1, c2]);
  expect(dispatched).toEqual(['A1', 'R1', 'A2', 'C1', 'A3', 'R2', 'A4', 'C2']);
  expect(channel.snapshot()).toMatchObject({ active: 0, pending: 0, suspended: false });
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    release = resolve;
  });
  const bounded = new IndependentChannel({
    execute: (work: () => Promise<unknown>) => ({ result: work(), cleanup }),
  });
  const pending: Promise<unknown>[] = [];
  try {
    for (const [kind, limit] of [
      ['A', 256],
      ['R', 4],
      ['C', 4],
    ] as const) {
      for (let i = 0; i < limit; i++)
        pending.push(bounded.run(kind, `${kind}:${i}`, async () => null));
      await expect(bounded.run(kind, `${kind}:overflow`, async () => null)).rejects.toThrow();
    }
  } finally {
    release();
    await Promise.allSettled(pending);
    await bounded.close();
    await channel.close();
  }
}, 10000);

it('suspends an uncertain real control lease, opens no replacement, and resumes only after budgeted maintenance proves full backend closure', async () => {
  await import(dispatcherPath);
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
    try {
      const http = await db.resources.acquireHttp();
      let failedClient: PoolClient | undefined;
      await expect(
        db.resources.withHttp(http, () =>
          db.independent.run('C', 'uncertain', async () => {
            failedClient = await db.pool.connect();
            failedClient!.on('error', () => {});
            await failedClient!.query('BEGIN');
            await failedClient!.query("SET LOCAL statement_timeout='20ms'");
            try {
              await failedClient!.query('SELECT pg_sleep(10)');
            } finally {
              failedClient!.release(true);
            }
          }),
        ),
      ).rejects.toThrow();
      http.finish();
      expect(db.resources.snapshot().http.active).toBe(1);
      expect(db.independent.snapshot().suspended).toBe(true);
      const count = db.pool.totalCount;
      let repaired = false;
      const next = db.independent.run('R', 'repair', async () => {
        const lease: PoolClient = await db.pool.connect();
        try {
          await lease.query('SELECT 1');
          repaired = true;
        } finally {
          lease.release();
        }
      });
      expect(repaired).toBe(false);
      expect(db.pool.totalCount).toBe(count);
      allowProof = true;
      const deadline = performance.now() + 1000;
      while (db.resources.snapshot().pendingCleanup > 0) {
        if (performance.now() > deadline) throw new Error('Maintenance closure proof absent');
        await db.resources.reconcilePending();
      }
      await next;
      expect(repaired).toBe(true);
      expect(db.independent.snapshot().suspended).toBe(false);
      expect(db.resources.snapshot().sql.independent).toBe(0);
      expect(db.resources.snapshot().http.active).toBe(0);
      // Continuously replenish each class against actual PG, with one control lease
      // held through protocol cleanup. Every class must finish all its work.
      const counts = { A: 0, R: 0, C: 0 };
      const issued = { A: 0, R: 0, C: 0 };
      const limit = { A: 24, R: 12, C: 12 };
      const order: string[] = [];
      async function producer(kind: 'A' | 'R' | 'C'): Promise<void> {
        while (issued[kind] < limit[kind]) {
          const key = `${kind}:${issued[kind]++}`;
          await db.independent.run(kind, key, async () => {
            const lease: PoolClient = await db.pool.connect();
            try {
              order.push(key);
              await lease.query('SELECT 1');
              expect(db.resources.snapshot().sql.independent).toBe(1);
              await expect(db.pool.connect()).rejects.toThrow('Nested SQL checkout');
              expect(() => db.resources.scope('foreground', () => null)).toThrow(
                'another resource class',
              );
              await expect(db.independent.run('A', 'nested', async () => null)).rejects.toThrow(
                'retaining a SQL lease',
              );
              counts[kind]++;
            } finally {
              lease.release();
            }
          });
        }
      }
      await Promise.all([producer('A'), producer('A'), producer('R'), producer('C')]);
      expect(counts).toEqual(limit);
      expect(order.length).toBe(48);
      for (const kind of ['A', 'R', 'C'] as const) {
        expect(order.filter((key) => key.startsWith(kind + ':'))).toEqual(
          Array.from({ length: limit[kind] }, (_, i) => `${kind}:${i}`),
        );
      }
      expect(db.independent.snapshot()).toMatchObject({ active: 0, pending: 0, suspended: false });
    } finally {
      await db.disconnect();
    }
  });
}, 120000);
