import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  seedSyntheticData,
  seedSyntheticReferralOrigins,
} from '../../prisma/seeds/synthetic.seed.js';
import { queryOne } from './appointments-fixture.js';
import { createReferralsTestDatabase } from './referrals-fixture.js';

type Fixture = Awaited<ReturnType<typeof createReferralsTestDatabase>>;
let clean: Fixture;
let upgrade: Fixture;
let client: Client;
let establishment: string;
let patient: string;
let specialty: string;
let actor: string;
const origin = randomUUID();
const now = '2026-12-01T12:00:00Z';
let originalPatients: string[];

async function insertReferral(
  connection: Client,
  folio: string,
  overrides: { holder?: string; destination?: string; version?: number } = {},
) {
  const id = randomUUID();
  const revision = randomUUID();
  await connection.query('BEGIN');
  try {
    await connection.query(
      `INSERT INTO referrals
       (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt,
        received_at, current_revision_id, version)
       VALUES ($1,$2,$3,$4,$5,'Origen de prueba',$6,$7,$8)`,
      [
        id,
        origin,
        folio,
        overrides.destination ?? establishment,
        overrides.holder ?? patient,
        now,
        revision,
        overrides.version ?? 1,
      ],
    );
    await connection.query(
      `INSERT INTO referral_revisions
       (id,referral_id,ordinal,recorded_by,recorded_at,issue_date,requested_specialty_id,source_ref,source_received_at)
       VALUES ($1,$2,1,$3,$4,'2026-12-01',$5,'SYN-SOURCE-001',$4)`,
      [revision, id, actor, now, specialty],
    );
    const event = randomUUID();
    await connection.query(
      `INSERT INTO referral_events
       (id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
       VALUES ($1,$2,1,$3,$4,'RECEIVED','RECEIVE',$5,$6)`,
      [event, id, revision, actor, now, randomUUID()],
    );
    await connection.query('COMMIT');
    return { id, revision, event };
  } catch (error) {
    await connection.query('ROLLBACK');
    throw error;
  }
}

beforeAll(async () => {
  clean = await createReferralsTestDatabase();
  clean.deploy();
  upgrade = await createReferralsTestDatabase();
  await upgrade.deployHistoricalPrefix();
  await seedSyntheticData(upgrade.db.prisma);
  originalPatients = (
    await upgrade.db.prisma.hospitalRecord.findMany({
      orderBy: { id: 'asc' },
      select: { id: true },
    })
  ).map(({ id }) => id);
  upgrade.deploy();
  await seedSyntheticData(clean.db.prisma);
  client = await clean.connect();
  establishment = (await clean.db.prisma.hraEstablishment.findFirstOrThrow()).id;
  patient = (await clean.db.prisma.hospitalRecord.findFirstOrThrow()).id;
  specialty = (await clean.db.prisma.specialty.findFirstOrThrow()).id;
  actor = randomUUID();
  await client.query(
    `INSERT INTO digital_accounts (id,email,password_hash,updated_at) VALUES ($1,$2,$3,$4)`,
    [actor, 'referral-foundation@synthetic.hra.local', 'fixture-no-login', now],
  );
  const { table } = await queryOne<{ table: string | null }>(
    client,
    "SELECT to_regclass('public.referrals')::text AS table",
  );
  if (table === null) {
    // RED fixture: temporary rows support real SQL operations before the production
    // migration exists. They intentionally have no referral constraints.
    await client.query(`
      CREATE TEMP TABLE referral_origins (id uuid, code text, label text);
      CREATE TEMP TABLE referrals (
        id uuid, origin_id uuid, folio text, establishment_id uuid, patient_id uuid,
        origin_label_at_receipt text, received_at timestamptz, current_revision_id uuid,
        version integer, state text DEFAULT 'RECEIVED'
      );
      CREATE TEMP TABLE referral_revisions (
        id uuid, referral_id uuid, ordinal integer, recorded_by uuid, recorded_at timestamptz,
        issue_date date, requested_specialty_id uuid, source_ref text, source_received_at timestamptz
      );
      CREATE TEMP TABLE referral_events (
        id uuid, referral_id uuid, sequence integer, revision_id uuid, actor_account_id uuid,
        to_state text, action text, occurred_at timestamptz, correlation_id uuid
      );
    `);
  }
  await client.query('INSERT INTO referral_origins (id,code,label) VALUES ($1,$2,$3)', [
    origin,
    'SYN-ORIGIN-TEST',
    'Origen de prueba',
  ]);
}, 90_000);

afterAll(async () => {
  await Promise.all([clean?.dispose(), upgrade?.dispose()]);
});

describe('referral foundation in PostgreSQL TEST', () => {
  it('preserves historical checksums and seeded records in both migration paths', async () => {
    expect(await clean.verifyHistoricalChecksums()).toHaveLength(10);
    expect(await upgrade.verifyHistoricalChecksums()).toHaveLength(10);
    await seedSyntheticData(upgrade.db.prisma);
    await seedSyntheticData(upgrade.db.prisma);
    const patients = await upgrade.db.prisma.hospitalRecord.findMany({ orderBy: { id: 'asc' } });
    expect(patients.map(({ id }) => id)).toEqual(originalPatients);
  }, 15_000);

  it('seeds descriptive origins idempotently without granting referral authority', async () => {
    await seedSyntheticReferralOrigins(upgrade.db.prisma);
    const before = await upgrade.db.prisma.referralOrigin.findMany({ orderBy: { code: 'asc' } });
    await seedSyntheticReferralOrigins(upgrade.db.prisma);
    expect(before).toHaveLength(2);
    expect(await upgrade.db.prisma.referralOrigin.findMany({ orderBy: { code: 'asc' } })).toEqual(
      before,
    );
    expect(await upgrade.db.prisma.referralScope.count()).toBe(0);
  });

  it('provisions and repeats only scopes explicitly assigned to a synthetic fixture account', async () => {
    await clean.grantReferralScope(actor, ['receive']);
    await clean.grantReferralScope(actor, ['receive']);
    expect(await clean.db.prisma.referralScope.findMany()).toEqual([
      { accountId: actor, establishmentId: establishment, action: 'receive', revokedAt: null },
    ]);
  });

  it('rejects a second receipt for the same origin and folio', async () => {
    await insertReferral(client, 'SYN-DUPLICATE');
    await expect(insertReferral(client, 'SYN-DUPLICATE')).rejects.toMatchObject({ code: '23505' });
  });

  it('prevents transfers of referral identity and removal of immutable evidence', async () => {
    const record = await insertReferral(client, 'SYN-IDENTITY');
    await expect(
      client.query('UPDATE referrals SET folio=$1 WHERE id=$2', ['SYN-CHANGED', record.id]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query('UPDATE referral_revisions SET ordinal=2 WHERE id=$1', [record.revision]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query('DELETE FROM referral_events WHERE id=$1', [record.event]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      client.query('DELETE FROM referral_origins WHERE id=$1', [origin]),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects unrelated destinations, non-synthetic holders and invalid initial version', async () => {
    await expect(
      insertReferral(client, 'SYN-DESTINATION', { destination: randomUUID() }),
    ).rejects.toMatchObject({ code: '23503' });
    const other = randomUUID();
    await client.query(
      `INSERT INTO hospital_records (id,synthetic_dni,hra_history_code,full_name,is_synthetic)
       VALUES ($1,'90000999','HRA-SYN-999','Prueba de rechazo',false)`,
      [other],
    );
    await expect(insertReferral(client, 'SYN-PATIENT', { holder: other })).rejects.toMatchObject({
      code: '23514',
    });
    await expect(insertReferral(client, 'SYN-VERSION', { version: 2 })).rejects.toMatchObject({
      code: '23514',
    });
    const accepted = await insertReferral(client, 'SYN-VALID');
    expect(
      await queryOne(client, 'SELECT version,state FROM referrals WHERE id=$1', [accepted.id]),
    ).toEqual({ version: 1, state: 'RECEIVED' });
  });
});
