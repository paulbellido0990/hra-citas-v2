import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertNotificationSchema,
  notificationContract,
} from '../contract/notifications-openapi-contract.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { deployNotificationLegacyCut } from './notification-fixture.js';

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
        deployNotificationLegacyCut(legacy, migrations);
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

  describe('transport integrity and irreversible accounting (T006/T007)', () => {
    let f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>;
    beforeAll(async () => {
      f = await createAppointmentsTestDatabase();
      f.deploy();
    }, 60_000);
    afterAll(async () => {
      await f?.dispose();
    });

    it('defines seven entities, nullable checked evidence and xid8, without recipient FKs on source', async () => {
      const c = await f.connect();
      const expected = [
        'notification_source_snapshots',
        'administrative_notifications',
        'notification_attempts',
        'demo_mail_captures',
        'notification_evidence',
        'notification_scopes',
        'notification_mechanism_states',
      ];
      const { rows } = await c.query<{
        table_name: string;
        column_name: string;
        udt_name: string;
        is_nullable: string;
      }>(
        "SELECT table_name,column_name,udt_name,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=ANY($1::text[])",
        [expected],
      );
      expect(new Set(rows.map((row) => row.table_name))).toEqual(new Set(expected));
      for (const field of [
        'account_digest_checked',
        'link_digest_checked',
        'contact_digest_checked',
        'resource_started_at',
        'consent_revision_checked',
      ]) {
        expect(
          rows.find(
            (row) => row.table_name === 'notification_attempts' && row.column_name === field,
          )?.is_nullable,
        ).toBe('YES');
      }
      expect(
        rows.find(
          (row) => row.table_name === 'notification_attempts' && row.column_name === 'resource_xid',
        )?.udt_name,
      ).toBe('xid8');
      const foreignKeys = await c.query<{ definition: string }>(
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='notification_source_snapshots'::regclass AND contype='f'",
      );
      expect(foreignKeys.rows).toHaveLength(1);
      expect(foreignKeys.rows[0]!.definition).toContain('appointment_events');
    });

    it('rejects mutable source evidence, extra slots, fabricated start and mismatched MIME integrity', async () => {
      const setup = await publishedAppointmentFixture(f);
      const offer = await setup.patient.get(setup.path).expect(200);
      const booked = await setup.patient
        .send(
          'post',
          '/appointments',
          {
            targetSlotId: offer.body.items[0].id,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201);
      const c = await f.connect();
      const event = await f.db.prisma.appointmentEvent.findFirstOrThrow({
        where: { appointmentId: booked.body.appointmentId },
      });
      const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
      const link = await f.db.prisma.accountHospitalLink.findUniqueOrThrow({
        where: { accountId: setup.patient.account.id },
      });
      const sourceId = randomUUID(),
        notificationId = randomUUID(),
        consentId = randomUUID();
      await c.query(
        `INSERT INTO notification_source_snapshots
        (id,source_event_id,establishment_id,appointment_id,assignment_id,kind,event_at,starts_at,assignment_recorded_at,account_id,link_id,verified_email,consent_event_id,consent_sequence,consent_version,consent_revision,decision,reason_code,correlation_id,payload_digest)
        VALUES($1,$2,$3,$4,$5,'CONFIRMATION',$6,$6::timestamptz+interval '1 hour',$6,$7,$8,$9,$10,1,'optin-v1',1,'ELIGIBLE','NONE',$11,$12)`,
        [
          sourceId,
          event.id,
          establishment.id,
          booked.body.appointmentId,
          booked.body.assignmentId,
          event.recordedAt,
          setup.patient.account.id,
          link.id,
          setup.patient.account.email,
          consentId,
          randomUUID(),
          'a'.repeat(64),
        ],
      );
      await expect(
        c.query("UPDATE notification_source_snapshots SET decision='INELIGIBLE' WHERE id=$1", [
          sourceId,
        ]),
      ).rejects.toThrow();
      await expect(
        c.query('DELETE FROM appointment_events WHERE id=$1', [event.id]),
      ).rejects.toThrow();
      await c.query(
        `INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
        SELECT $1,id,source_event_id,account_id,assignment_id,kind,establishment_id,link_id,verified_email,consent_event_id,consent_revision,event_at,starts_at,event_at,starts_at,correlation_id FROM notification_source_snapshots WHERE id=$2`,
        [notificationId, sourceId],
      );
      await expect(
        c.query('UPDATE administrative_notifications SET budget_used=4 WHERE id=$1', [
          notificationId,
        ]),
      ).rejects.toThrow();
      await c.query('UPDATE administrative_notifications SET budget_used=1 WHERE id=$1', [
        notificationId,
      ]);
      await expect(
        c.query('UPDATE administrative_notifications SET budget_used=0 WHERE id=$1', [
          notificationId,
        ]),
      ).rejects.toThrow();
      const attemptId = randomUUID();
      await c.query(
        `INSERT INTO notification_attempts(id,notification_id,ordinal,resource_xid,resource_lock_key,nonce,prepared_correlation_id)
        VALUES($1,$2,1,pg_current_xact_id(),123,$3,$4)`,
        [attemptId, notificationId, randomUUID(), randomUUID()],
      );
      await expect(
        c.query("UPDATE notification_attempts SET start_certainty='CONFIRMED' WHERE id=$1", [
          attemptId,
        ]),
      ).rejects.toThrow();
      await expect(
        c.query('UPDATE notification_attempts SET ordinal=2 WHERE id=$1', [attemptId]),
      ).rejects.toThrow();
      await expect(
        c.query('DELETE FROM notification_attempts WHERE id=$1', [attemptId]),
      ).rejects.toThrow();
      await expect(
        c.query(
          `INSERT INTO demo_mail_captures(id,notification_id,attempt_id,envelope_from,envelope_to,rfc822_bytes,mime_sha256,octet_length,message_id,resource_started_at,resource_xid,correlation_id,template_version)
        VALUES($1,$2,$3,'demo@synthetic.hra.local',$4,$5,$6,7,'opaque@synthetic.hra.local',clock_timestamp(),pg_current_xact_id(),$7,'v1')`,
          [
            randomUUID(),
            notificationId,
            attemptId,
            setup.patient.account.email,
            Buffer.from('not matching'),
            'b'.repeat(64),
            randomUUID(),
          ],
        ),
      ).rejects.toThrow();
    }, 30_000);
  });
});
