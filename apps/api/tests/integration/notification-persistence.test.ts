import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertNotificationSchema,
  notificationContract,
} from '../contract/notifications-openapi-contract.js';
import { createAppointmentsTestDatabase } from './appointments-fixture.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';

describe('SPEC-007 persistence foundations', () => {
  it('compiles nine contract schemas and enforces certainty and recovery boundaries (T003)', () => {
    expect(Object.keys(notificationContract.components.schemas)).toHaveLength(9);
    for (const name of Object.keys(notificationContract.components.schemas)) {
      assertNotificationSchema(name, {}, false);
    }
    const id = randomUUID();
    assertNotificationSchema('RecoveryView', {
      id,
      state: 'EVALUATION_QUEUED',
      version: 1,
      correlationId: id,
    });
    assertNotificationSchema(
      'RecoveryView',
      { id, state: 'ACCEPTED', version: 1, correlationId: id },
      false,
    );
    assertNotificationSchema('RecoverRequest', { expectedVersion: 1 });
    assertNotificationSchema('RecoverRequest', { expectedVersion: 1, force: true }, false);
  });

  describe('additive audit actions and historical migrations (T004/T005)', () => {
    let f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>;
    beforeAll(async () => {
      f = await createAppointmentsTestDatabase();
      f.deploy();
    }, 60_000);
    afterAll(async () => {
      await f?.dispose();
    });

    it('retains 0001–0017 checksums and exposes each new audit action after clean deploy', async () => {
      const client = await f.connect();
      const migrations = readdirSync(new URL('../../prisma/migrations/', import.meta.url))
        .filter((name) => /^00(?:0\d|1[0-7])_/.test(name))
        .sort();
      expect(migrations).toHaveLength(17);
      const applied = await client.query<{ migration_name: string; checksum: string }>(
        'SELECT migration_name,checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
      );
      for (const name of migrations) {
        const text = readFileSync(
          new URL('../../prisma/migrations/' + name + '/migration.sql', import.meta.url),
          'utf8',
        ).replaceAll('\r\n', '\n');
        const hashes = [text, text.replaceAll('\n', '\r\n')].map((value) =>
          createHash('sha256').update(value).digest('hex'),
        );
        expect(hashes).toContain(applied.rows.find((row) => row.migration_name === name)?.checksum);
      }
      const actual = await client.query<{ value: string }>(
        'SELECT unnest(enum_range(NULL::"AuditAction"))::text AS value',
      );
      const actions = (notificationContract as unknown as { 'x-audit-actions': string[] })[
        'x-audit-actions'
      ];
      expect(actions).toHaveLength(6);
      expect(actual.rows.map((row) => row.value)).toEqual(expect.arrayContaining(actions));
    });

    it('upgrades a populated 0017 cut without deleting synthetic records or old audit actions', async () => {
      const legacy = await createAppointmentsTestDatabase();
      try {
        const migrations = readdirSync(new URL('../../prisma/migrations/', import.meta.url))
          .filter((name) => /^00(?:0\d|1[0-7])_/.test(name))
          .sort();
        await legacy.deployLegacy(migrations);
        await seedSyntheticData(legacy.db.prisma);
        const before = await legacy.db.prisma.hospitalRecord.findMany({ orderBy: { id: 'asc' } });
        expect(before.length).toBeGreaterThanOrEqual(2);
        legacy.deploy();
        expect(await legacy.db.prisma.hospitalRecord.findMany({ orderBy: { id: 'asc' } })).toEqual(
          before,
        );
        const client = await legacy.connect();
        const { rows } = await client.query<{ value: string }>(
          'SELECT unnest(enum_range(NULL::"AuditAction"))::text AS value',
        );
        expect(rows.map((row) => row.value)).toEqual(
          expect.arrayContaining([
            'ACCOUNT_REGISTERED',
            'NOTIFICATION_CONSENT_UPDATED',
            'NOTIFICATION_PREPARED',
            'NOTIFICATION_CAPTURE_ACCEPTED',
            'NOTIFICATION_SUPPRESSED',
            'NOTIFICATION_OUTCOME_UNKNOWN',
            'NOTIFICATION_RECOVERY_REQUESTED',
            'NOTIFICATION_RECOVERY_RESOLVED',
          ]),
        );
      } finally {
        await legacy.dispose();
      }
    }, 60_000);
  });
});
