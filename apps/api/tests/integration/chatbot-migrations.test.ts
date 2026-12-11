import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testMaintenanceUrl } from '../support/test-database-target.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');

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

    // daily_limit <= 20
    await expect(
      client.query(
        `INSERT INTO chatbot_quota_daily (quota_date_pt, daily_limit, used_count) VALUES ('2026-12-15', 25, 0)`,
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
