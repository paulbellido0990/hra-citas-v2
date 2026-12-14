import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMaintenanceUrl } from '../support/test-database-target.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

it('R1 upgrades a populated 0024 database through 0028, preserves synthetic domain data and historical uncertain evidence', async () => {
  const source = process.env.DATABASE_URL!;
  const name = `hra_spec012_upgrade_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = new Client({ connectionString: testMaintenanceUrl(source).href });
  await admin.connect();
  const target = new URL(source);
  target.pathname = `/${name}`;
  const upgrade = new Client({ connectionString: target.href });
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
    await upgrade.connect();
    const directory = path.join(REPO_ROOT, 'apps/api/prisma/migrations');
    const migrations = readdirSync(directory)
      .filter((item) => /^\d{4}_/.test(item))
      .sort();
    for (const migration of migrations.filter((item) => Number(item.slice(0, 4)) <= 24)) {
      await upgrade.query(readFileSync(path.join(directory, migration, 'migration.sql'), 'utf8'));
    }
    const id = randomUUID();
    await upgrade.query(
      `INSERT INTO hospital_records(id,synthetic_dni,hra_history_code,full_name,is_synthetic,data_source)
      VALUES($1,'90009991','R1-UPGRADE','Synthetic populated 0024',true,'DEMO_SEED')`,
      [id],
    );
    for (const migration of migrations.filter((item) =>
      [25, 26].includes(Number(item.slice(0, 4))),
    )) {
      await upgrade.query(readFileSync(path.join(directory, migration, 'migration.sql'), 'utf8'));
    }
    const evidence = randomUUID();
    await upgrade.query(
      `INSERT INTO chatbot_quota_daily(quota_date_pt,daily_limit,used_count,uncertain_count) VALUES('2026-12-10',20,1,1)`,
    );
    await upgrade.query(
      `INSERT INTO chatbot_quota_dispatch_log(id,dispatched_at,reserved_tokens,dispatch_status) VALUES($1,'2026-12-10T20:00:00Z',5120,'DISPATCH_UNCERTAIN')`,
      [evidence],
    );
    await upgrade.query(
      `UPDATE chatbot_concurrency_leases SET state='UNCERTAIN',lease_id=$1,last_dispatch_status='DISPATCH_UNCERTAIN' WHERE slot_no=1`,
      [randomUUID()],
    );
    for (const migration of migrations.filter((item) => Number(item.slice(0, 4)) >= 27)) {
      await upgrade.query(readFileSync(path.join(directory, migration, 'migration.sql'), 'utf8'));
    }
    expect(
      (await upgrade.query('SELECT full_name FROM hospital_records WHERE id=$1', [id])).rows,
    ).toEqual([{ full_name: 'Synthetic populated 0024' }]);
    const row = (
      await upgrade.query('SELECT * FROM chatbot_quota_dispatch_log WHERE id=$1', [evidence])
    ).rows[0];
    expect(row.dispatch_status).toBe('DISPATCH_UNCERTAIN');
    expect(row.authorized_until.getTime() - row.reserved_at.getTime()).toBe(12000);
    expect(
      (await upgrade.query('SELECT state FROM chatbot_concurrency_leases WHERE slot_no=1')).rows[0]
        .state,
    ).toBe('UNCERTAIN');
    expect(
      (await upgrade.query('SELECT rpm_limit FROM chatbot_quota_daily')).rows[0].rpm_limit,
    ).toBeNull();
    await expect(
      upgrade.query(
        `UPDATE chatbot_quota_dispatch_log SET authorized_until=reserved_at+INTERVAL '13 seconds' WHERE id=$1`,
        [evidence],
      ),
    ).rejects.toThrow(/chatbot_dispatch_authorization_bound/);
  } finally {
    await upgrade.end();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  }
}, 60000);

describe('T011 — SPEC-012 additive migrations 0025/0026 clean install, upgrade & CHECK constraints', () => {
  let baseUrl = '';
  let dbName = '';
  let client: Client;

  beforeAll(async () => {
    dotenv.config({ path: path.join(REPO_ROOT, 'apps/api/.env') });
    baseUrl = process.env.DATABASE_URL ?? '';
    expect(baseUrl).not.toBe('');
    dbName = `hra_spec012_mig_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const target = new URL(baseUrl);
    target.pathname = `/${dbName}`;

    const admin = new Client({ connectionString: testMaintenanceUrl(baseUrl).href });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${dbName}"`);
    } finally {
      await admin.end();
    }

    execFileSync(
      process.execPath,
      [path.join(REPO_ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
      {
        cwd: path.join(REPO_ROOT, 'apps/api'),
        env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: target.toString() },
        stdio: 'pipe',
      },
    );

    client = new Client({ connectionString: target.toString() });
    await client.connect();
  }, 60_000);

  afterAll(async () => {
    if (client) await client.end().catch(() => undefined);
    if (baseUrl && dbName) {
      const admin = new Client({ connectionString: testMaintenanceUrl(baseUrl).href });
      await admin.connect();
      try {
        await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      } finally {
        await admin.end();
      }
    }
  });

  it('creates all 7 governance tables, seeds 2 concurrency lease slots, and has 0 conversation history tables', async () => {
    const tables = await client.query<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'chatbot_%' ORDER BY tablename`,
    );
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      'chatbot_action_drafts',
      'chatbot_concurrency_leases',
      'chatbot_intent_metrics',
      'chatbot_opaque_handles',
      'chatbot_quota_daily',
      'chatbot_quota_dispatch_log',
      'chatbot_session_epochs',
    ]);

    const leases = await client.query<{ slot_no: number; state: string }>(
      `SELECT slot_no, state FROM chatbot_concurrency_leases ORDER BY slot_no`,
    );
    expect(leases.rows).toEqual([
      { slot_no: 1, state: 'AVAILABLE' },
      { slot_no: 2, state: 'AVAILABLE' },
    ]);
  });

  it('enforces PostgreSQL CHECK constraints on leases, daily quota, dispatch log, and metrics', async () => {
    // slot_no IN (1, 2)
    await expect(
      client.query(
        `INSERT INTO chatbot_concurrency_leases (slot_no, state) VALUES (3, 'AVAILABLE')`,
      ),
    ).rejects.toThrow(/chatbot_concurrency_leases_slot_check/);

    // daily_limit <= 200
    await expect(
      client.query(
        `INSERT INTO chatbot_quota_daily (quota_date_pt, daily_limit, used_count) VALUES ('2026-12-15', 250, 0)`,
      ),
    ).rejects.toThrow(/chatbot_quota_daily_limit_check/);

    // reserved_tokens <= 5120
    await expect(
      client.query(
        `INSERT INTO chatbot_quota_dispatch_log (id, reserved_tokens) VALUES ($1::uuid, 6000)`,
        [randomUUID()],
      ),
    ).rejects.toThrow(/chatbot_quota_dispatch_log_reserved_check/);

    // negative metrics rejected
    await expect(
      client.query(
        `INSERT INTO chatbot_intent_metrics (metric_date_utc, intent_code, operational_mode, outcome_code, usage_estimated, request_count)
         VALUES ('2026-12-15', 'FAQ_HELP', 'STUB', 'SUCCESS', false, -1)`,
      ),
    ).rejects.toThrow(/chatbot_intent_metrics_request_count_check/);
  });
});
