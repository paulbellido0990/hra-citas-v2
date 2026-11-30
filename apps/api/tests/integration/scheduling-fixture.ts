import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from 'dotenv';
import { Client, type QueryResultRow } from 'pg';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';

const root = path.resolve(import.meta.dirname, '../../../..');
const apiDir = path.join(root, 'apps/api');
export const legacyMigrations = ['0001_init_auth_roles', '0002_hra_catalogs'] as const;

function loopbackTestUrl(requiredPort?: string) {
  dotenv.config({ path: path.join(root, '.env') });
  const url = new URL(process.env.DATABASE_URL ?? '');
  const safeHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !safeHost ||
    (requiredPort !== undefined &&
      url.port !== requiredPort &&
      !(process.env.CI === 'true' && url.port === '5432' && url.pathname === '/hra_citas_v2_ci')) ||
    ['host', 'hostaddr', 'service', 'port', 'options'].some((key) => url.searchParams.has(key))
  ) {
    throw new Error('SPEC-003 tests require the loopback PostgreSQL service.');
  }
  url.search = '';
  url.pathname = '/postgres';
  return url;
}

export async function createSchedulingTestDatabase(
  options: { prefix?: 'hra_test_appointments_'; requiredPort?: '5433' } = {},
) {
  const maintenance = loopbackTestUrl(options.requiredPort);
  const admin = new Client({ connectionString: maintenance.href });
  const name = (options.prefix ?? 'hra_test_scheduling_') + randomUUID().replaceAll('-', '');
  const url = new URL('/' + name, maintenance);
  const connections = new Set<Client>();
  await admin.connect();
  try {
    await admin.query('CREATE DATABASE "' + name + '" TEMPLATE template0');
  } catch (error) {
    await admin.end();
    throw error;
  }
  const db = createDatabaseContext(url.href);

  async function connect() {
    const client = new Client({ connectionString: url.href });
    try {
      await client.connect();
      const result = await client.query<{ name: string }>('SELECT current_database() AS name');
      if (result.rows[0]?.name !== name) throw new Error('Unexpected SPEC-003 test database.');
      connections.add(client);
      return client;
    } catch (error) {
      await client.end();
      throw error;
    }
  }

  function prisma(...args: string[]) {
    execFileSync(
      process.execPath,
      [path.join(root, 'node_modules/prisma/build/index.js'), ...args],
      {
        cwd: apiDir,
        env: { ...process.env, DATABASE_URL: url.href },
        stdio: 'pipe',
      },
    );
  }

  return {
    db,
    url: url.href,
    connect,
    deploy: () => prisma('migrate', 'deploy'),
    async deployLegacy(migrations: readonly string[] = legacyMigrations) {
      const client = await connect();
      for (const migration of migrations) {
        await client.query(
          readFileSync(path.join(apiDir, 'prisma/migrations', migration, 'migration.sql'), 'utf8'),
        );
        prisma('migrate', 'resolve', '--applied', migration);
      }
    },
    async dispose() {
      const results = await Promise.allSettled([
        db.disconnect(),
        ...[...connections].map((client) => client.end()),
      ]);
      try {
        await admin.query('DROP DATABASE "' + name + '"');
      } finally {
        await admin.end();
      }
      for (const result of results) if (result.status === 'rejected') throw result.reason;
    },
  };
}

export function schedulingClock(initial: string) {
  let current = new Date(initial);
  return {
    now: () => new Date(current),
    set(value: string) {
      current = new Date(value);
    },
  };
}

export async function queryOne<T extends QueryResultRow>(
  client: Client,
  sql: string,
  params: unknown[] = [],
) {
  const result = await client.query<T>(sql, params);
  if (result.rows.length !== 1 || !result.rows[0])
    throw new Error('Expected exactly one PostgreSQL row.');
  return result.rows[0];
}

export async function waitForBlock(observer: Client, waiting: number, blocker: number) {
  const start = performance.now();
  const deadline = start + 4_000;
  do {
    const result = await queryOne<{ blocked: boolean }>(
      observer,
      'SELECT $2::int = ANY(pg_blocking_pids($1)) AS blocked',
      [waiting, blocker],
    );
    if (result.blocked) return performance.now() - start;
    await delay(10);
  } while (performance.now() < deadline);
  throw new Error('The expected PostgreSQL lock wait was never observed.');
}

export async function waitForBlockedTransactions(
  observer: Client,
  blocker: number,
  expected: number,
) {
  const start = performance.now();
  const deadline = start + 4_000;
  do {
    const { waiting } = await queryOne<{ waiting: number }>(
      observer,
      `
      WITH RECURSIVE chain(pid) AS (
        SELECT $1::int UNION SELECT activity.pid
        FROM pg_stat_activity activity, chain
        WHERE activity.datname=current_database() AND chain.pid=ANY(pg_blocking_pids(activity.pid))
      )
      SELECT COUNT(*)::int-1 AS waiting FROM chain`,
      [blocker],
    );
    if (waiting === expected) return performance.now() - start;
    await delay(10);
  } while (performance.now() < deadline);
  throw new Error('Expected PostgreSQL lock chain was not observed.');
}
