import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';
import { createReferralHttpFixture } from './referrals-fixture.js';
import { queryOne } from './appointments-fixture.js';

const entryCount = 100_000;

it('paginates 100000 synthetic references without omissions or leaking across scopes', async () => {
  const fixture = await createReferralHttpFixture();
  try {
    const worker = await fixture.employee(['read_work']);
    const outsider = await fixture.employee([]);
    const secondReader = await fixture.employee(['read_work']);
    const db = fixture.db.prisma;
    const client = await fixture.connect();
    const hra = await db.hraEstablishment.findFirstOrThrow();
    const data = fixture.intake('SYN-SCALE');
    await client.query('BEGIN');
    try {
      await client.query(
        `CREATE TEMP TABLE scale_referral_ids ON COMMIT DROP AS
        SELECT series, gen_random_uuid() AS id, gen_random_uuid() AS revision_id
        FROM generate_series(1,$1::int) AS series`,
        [entryCount],
      );
      await client.query(
        `
        INSERT INTO referrals(id,origin_id,folio,establishment_id,patient_id,origin_label_at_receipt,received_at,current_revision_id)
        SELECT id,$1,'SYN-SCALE-' || series,$2,$3,'Origen de escala sintético',
          '2026-11-29T13:00:00Z'::timestamptz - ((series / 10) * interval '1 second'),revision_id
        FROM scale_referral_ids`,
        [data.originId, hra.id, data.patientId],
      );
      await client.query(
        `
        INSERT INTO referral_revisions(id,referral_id,ordinal,recorded_by,recorded_at,issue_date,requested_specialty_id,source_ref,source_received_at)
        SELECT revision_id,id,1,$1,'2026-11-29T12:00:00Z','2026-11-29',$2,'SYN-SOURCE-001','2026-11-29T12:00:00Z'
        FROM scale_referral_ids`,
        [worker.account.id, data.requestedSpecialtyId],
      );
      await client.query(
        `
        INSERT INTO referral_events(id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
        SELECT gen_random_uuid(),id,1,revision_id,$1,'RECEIVED','RECEIVE','2026-11-29T13:00:00Z',gen_random_uuid()
        FROM scale_referral_ids`,
        [worker.account.id],
      );
      await client.query('COMMIT');
    } catch (cause) {
      await client.query('ROLLBACK');
      throw cause;
    }
    await client.query('ANALYZE referrals');
    const plan = await client.query(
      `
      EXPLAIN (FORMAT JSON) SELECT id FROM referrals
      WHERE establishment_id=$1 AND state='RECEIVED' AND origin_id=$2
      ORDER BY received_at DESC,id DESC LIMIT 101`,
      [hra.id, data.originId],
    );
    expect(JSON.stringify(plan.rows)).toMatch(/referrals_work_(origin|state|order)_idx/);
    const initial = '/admin/referrals?state=RECEIVED&limit=100';
    const denied = await outsider.get(initial).expect(403);
    expect(denied.body).not.toHaveProperty('items');
    expect(denied.body).not.toHaveProperty('total');

    const oracle = await client.query<{ id: string }>(
      `SELECT id FROM referrals
      WHERE establishment_id=$1 AND state='RECEIVED' ORDER BY received_at DESC,id DESC`,
      [hra.id],
    );
    expect(oracle.rowCount).toBe(entryCount);
    const measured: number[] = [];
    let seen = 0;
    let cursor: string | null = null;
    do {
      const before = performance.now();
      const address: string = initial + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
      const page = await worker.get(address).expect(200);
      measured.push(performance.now() - before);
      expect(page.body).not.toHaveProperty('total');
      for (const row of page.body.items) {
        if (row.referralId !== oracle.rows[seen]?.id) {
          throw new Error('Pagination diverged from the DB oracle at position ' + seen);
        }
        seen++;
      }
      if (!cursor && page.body.nextCursor) {
        const suffix = '&cursor=' + encodeURIComponent(page.body.nextCursor);
        await outsider.get(initial + suffix).expect(403);
        await secondReader.get(initial + suffix).expect(400);
        await worker.get('/admin/referrals?state=ACCEPTED&limit=100' + suffix).expect(400);
      }
      cursor = page.body.nextCursor;
      if (measured.length > entryCount / 100) throw new Error('Pagination did not terminate.');
    } while (cursor);
    expect(seen).toBe(entryCount);
    expect(measured).toHaveLength(1000);
    const count = await queryOne<{ count: number }>(
      client,
      'SELECT count(*)::int AS count FROM referrals WHERE establishment_id=$1',
      [hra.id],
    );
    expect(count.count).toBe(entryCount);
    measured.sort((one, two) => one - two);
    console.info('SPEC-005 scale evidence', {
      rows: seen,
      pages: measured.length,
      unexpectedErrors: 0,
      p50Ms: measured[499],
      p95Ms: measured[949],
      maxMs: measured.at(-1),
      plan: JSON.stringify(plan.rows).match(/referrals_work_(?:origin|state|order)_idx/)?.[0],
    });
  } finally {
    await fixture.dispose();
  }
}, 240_000);
