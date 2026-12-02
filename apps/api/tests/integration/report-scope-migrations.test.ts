import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createAppointmentsTestDatabase, queryOne } from './appointments-fixture.js';

const historical = readdirSync(new URL('../../prisma/migrations/', import.meta.url))
  .filter((name) => /^(?:000[1-9]|001[0-9])_/.test(name))
  .sort();

describe('SPEC-008 report scope migration', () => {
  it('installs on a clean database without assigning any report scope', async () => {
    const fixture = await createAppointmentsTestDatabase();
    try {
      fixture.deploy();
      await seedSyntheticData(fixture.db.prisma);
      await seedSyntheticData(fixture.db.prisma);
      const client = await fixture.connect();
      expect(await queryOne(client, 'SELECT count(*)::int AS total FROM report_scopes')).toEqual({
        total: 0,
      });
      expect(
        await queryOne(client, 'SELECT enum_range(NULL::"ReportScopeAction")::text AS actions'),
      ).toEqual({
        actions:
          '{appointments_read,appointments_export,referrals_read,referrals_export,diagnostics_read}',
      });
    } finally {
      await fixture.dispose();
    }
  }, 120_000);

  it('upgrades a populated 0019 database and enforces scope keys', async () => {
    const fixture = await createAppointmentsTestDatabase();
    try {
      expect(historical).toHaveLength(19);
      await fixture.deployLegacy(historical);
      await seedSyntheticData(fixture.db.prisma);
      const client = await fixture.connect();
      const account = await fixture.db.prisma.digitalAccount.create({
        data: { email: 'spec008-upgrade@synthetic.hra.local', passwordHash: 'synthetic-test-only' },
      });
      const establishment = await fixture.db.prisma.hraEstablishment.findFirstOrThrow();
      const historicalAudit = randomUUID();
      await client.query(
        `INSERT INTO security_audit_logs
          (id, occurred_at, correlation_id, actor_account_id, action, target_resource, outcome, metadata)
         VALUES ($1, clock_timestamp(), $2, $3, 'AUTHORIZATION_DENIED', 'digital_account', 'DENIED', '{}')`,
        [historicalAudit, randomUUID(), account.id],
      );
      fixture.deploy();
      expect(await queryOne(client, 'SELECT count(*)::int AS total FROM report_scopes')).toEqual({
        total: 0,
      });
      expect(
        await fixture.db.prisma.digitalAccount.findUnique({ where: { id: account.id } }),
      ).toEqual(account);
      expect(
        await queryOne(client, 'SELECT id FROM security_audit_logs WHERE id=$1', [historicalAudit]),
      ).toEqual({ id: historicalAudit });
      const insert = `INSERT INTO report_scopes
        (account_id, establishment_id, action, generation, updated_at)
        VALUES ($1, $2, 'appointments_read', $3, clock_timestamp())`;
      await client.query(insert, [account.id, establishment.id, randomUUID()]);
      await expect(
        client.query(insert, [account.id, establishment.id, randomUUID()]),
      ).rejects.toMatchObject({ code: '23505' });
      await expect(
        client.query(insert, [randomUUID(), establishment.id, randomUUID()]),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(
        client.query(insert, [account.id, randomUUID(), randomUUID()]),
      ).rejects.toMatchObject({ code: '23503' });
    } finally {
      await fixture.dispose();
    }
  }, 180_000);
});
