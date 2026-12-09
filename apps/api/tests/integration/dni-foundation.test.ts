import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { describe, expect, it } from 'vitest';
import { RoleCode } from '../../src/generated/prisma/client.js';
import { REPO_ROOT, Spec011DniLab } from '../support/spec011-dni-lab.js';
import { testMaintenanceUrl } from '../support/test-database-target.js';

describe('SPEC-011 Foundation: migrations 0023/0024 and isolated lab harness (T016)', () => {
  it('boots clean install (0001-0024), FastAPI stub, 2 Express replicas, exclusive ADMISION_HRA permission, and cleans up', async () => {
    const lab = await Spec011DniLab.start({ label: 't016clean' });
    try {
      const healthRes = await fetch(`${lab.fastApiUrl}/internal/v1/health`);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: 'ok' });

      const rolePerms = await lab.db.prisma.rolePermission.findMany({
        where: {
          permission: {
            resource: 'hospital_record',
            action: 'dni_adapter_lookup',
          },
        },
        include: { role: true },
      });
      expect(rolePerms.map((rp) => rp.role.code)).toEqual([RoleCode.ADMISION_HRA]);

      const actor = await lab.createActor({
        localName: 'adm-smoke',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      expect(actor.accountId).toBeTruthy();
      expect(actor.csrfToken).toBeTruthy();
    } finally {
      await lab.stop();
    }
  }, 30_000);

  it('upgrades a populated SPEC-006 database (0001-0022 -> 0023-0024) preserving existing rows and enabling DNI_ADAPTER_STUB', async () => {
    dotenv.config({ path: path.join(REPO_ROOT, '.env') });
    const maint = testMaintenanceUrl(process.env.DATABASE_URL);
    const upgDb = `hra_test_spec011_upg_${randomBytes(6).toString('hex')}`;
    const upgUrl = new URL(maint.href);
    upgUrl.pathname = `/${upgDb}`;

    const admin = new Client({ connectionString: maint.href });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE "${upgDb}"`);
      const target = new Client({ connectionString: upgUrl.href });
      await target.connect();
      try {
        const migDir = path.join(REPO_ROOT, 'apps/api/prisma/migrations');
        const dirs = fs
          .readdirSync(migDir)
          .filter((d) => /^\d{4}_/.test(d))
          .sort();
        for (const d of dirs.filter((x) => x < '0023_')) {
          await target.query(fs.readFileSync(path.join(migDir, d, 'migration.sql'), 'utf8'));
        }

        const roleId = randomUUID();
        const accId = randomUUID();
        const recId = randomUUID();
        await target.query(
          `INSERT INTO roles (id, code, description, is_privileged) VALUES ($1, 'ADMISION_HRA', 'test', true)`,
          [roleId],
        );
        await target.query(
          `INSERT INTO digital_accounts (id, email, password_hash, status, mfa_status, updated_at) VALUES ($1, 'upg@synthetic.hra.local', 'hash', 'ACTIVE', 'ENABLED', now())`,
          [accId],
        );
        await target.query(
          `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source, created_by_account_id) VALUES ($1, '91000001', 'HRA-SYN-9901', 'PACIENTE UPGRADE', true, 'MANUAL_HRA', $2)`,
          [recId, accId],
        );

        for (const d of dirs.filter((x) => x >= '0023_')) {
          await target.query(fs.readFileSync(path.join(migDir, d, 'migration.sql'), 'utf8'));
        }

        // Verify existing SPEC-006 row intact
        const existing = await target.query<{ data_source: string }>(
          `SELECT data_source::text FROM hospital_records WHERE id = $1`,
          [recId],
        );
        expect(existing.rows[0]?.data_source).toBe('MANUAL_HRA');

        // Verify new DNI_ADAPTER_STUB accepted in hospital_records and hospital_record_corrections
        const rec2Id = randomUUID();
        await target.query(
          `INSERT INTO hospital_records (id, synthetic_dni, hra_history_code, full_name, is_synthetic, data_source, created_by_account_id) VALUES ($1, '91000002', 'HRA-SYN-9902', 'PACIENTE STUB', true, 'DNI_ADAPTER_STUB', $2)`,
          [rec2Id, accId],
        );
        await target.query(
          `INSERT INTO hospital_record_corrections (id, hospital_record_id, sequence, actor_account_id, reason_code, changed_fields, previous_full_name, new_full_name, data_source, correlation_id) VALUES ($1, $2, 1, $3, 'NAME_TYPO_CORRECTION', ARRAY['fullName'], 'PACIENTE UPGRADE', 'PACIENTE UPGRADE CORREGIDO', 'DNI_ADAPTER_STUB', $4)`,
          [randomUUID(), recId, accId, randomUUID()],
        );

        // Verify exclusive ADMISION_HRA permission
        const permCheck = await target.query<{ code: string }>(
          `SELECT r.code::text FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id WHERE p.resource = 'hospital_record' AND p.action = 'dni_adapter_lookup'`,
        );
        expect(permCheck.rows.map((r) => r.code)).toEqual(['ADMISION_HRA']);
      } finally {
        await target.end();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS "${upgDb}" WITH (FORCE)`).catch(() => undefined);
      await admin.end();
    }
  }, 30_000);
});
