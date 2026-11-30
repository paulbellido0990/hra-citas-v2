import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createReferralHttpFixture } from './referrals-fixture.js';

let fixture: Awaited<ReturnType<typeof createReferralHttpFixture>>;
const root = '/admin/referrals';
beforeAll(async () => {
  fixture = await createReferralHttpFixture();
}, 45_000);
afterAll(async () => {
  await fixture?.dispose();
});

it('validates controlled origin, patient and administrative source before inserting', async () => {
  const worker = await fixture.employee(['receive']);
  const data = fixture.intake('SYN-VALIDATE');
  for (const sample of [
    { ...data, originId: randomUUID() },
    { ...data, patientId: randomUUID() },
    { ...data, sourceRef: 'VERIFIED-ELSEWHERE' },
  ])
    await worker.send('post', root, sample, randomUUID()).expect(400);
  expect(await fixture.db.prisma.referral.count({ where: { folio: data.folio } })).toBe(0);
});

it('resolves equivalent replay, conflicting replay and competing same-origin receipts independently', async () => {
  const worker = await fixture.employee(['receive']);
  const other = await fixture.employee(['receive']);
  const third = await fixture.employee(['receive']);
  const data = fixture.intake('SYN-COMPETITION');
  const key = randomUUID();
  const created = await worker.send('post', root, data, key).expect(201);
  const replay = await worker.send('post', root, { ...data }, key).expect(201);
  expect(replay.headers['idempotency-replayed']).toBe('true');
  expect(replay.body).toEqual(created.body);
  const conflict = await worker
    .send('post', root, { ...data, folio: 'SYN-OTHER' }, key)
    .expect(409);
  expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  const duplicate = await worker.send('post', root, data, randomUUID()).expect(409);
  expect(duplicate.body.code).toBe('REFERRAL_DUPLICATE');
  await other
    .send('post', root, { ...data, originId: fixture.origins[1]!.id }, randomUUID())
    .expect(201);
  const simultaneous = fixture.intake('SYN-RACE');
  const outcomes = await Promise.all(
    [other, third].map((employee) => employee.send('post', root, simultaneous, randomUUID())),
  );
  expect(outcomes.map((response) => response.status).sort()).toEqual([201, 409]);
  expect(outcomes.find((response) => response.status === 409)?.body.code).toBe(
    'REFERRAL_DUPLICATE',
  );
  expect(await fixture.db.prisma.referral.count({ where: { folio: simultaneous.folio } })).toBe(1);
});

it('uses a total cursor order even when receivedAt ties and binds it to actor and filters', async () => {
  const worker = await fixture.employee(['receive', 'read_work']);
  const other = await fixture.employee(['read_work']);
  const denied = await fixture.employee([]);
  const payloads = ['SYN-CURSOR-A', 'SYN-CURSOR-B'].map((folio) => fixture.intake(folio));
  const rows = [];
  for (const data of payloads)
    rows.push((await worker.send('post', root, data, randomUUID()).expect(201)).body.referralId);
  const results: string[] = [];
  let cursor: string | null = null;
  do {
    const query: string =
      'state=RECEIVED&limit=1' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const first = await worker.get(root + '?' + query).expect(200);
    if (!cursor && first.body.nextCursor) {
      const suffix = '&cursor=' + encodeURIComponent(first.body.nextCursor);
      await other.get(root + '?state=RECEIVED&limit=1' + suffix).expect(400);
      await worker.get(root + '?state=ACCEPTED&limit=1' + suffix).expect(400);
      await denied.get(root + '?state=RECEIVED&limit=1' + suffix).expect(403);
    }
    for (const row of first.body.items) results.push(row.referralId);
    cursor = first.body.nextCursor;
    expect(results.length).toBeLessThanOrEqual(5);
  } while (cursor);
  const oracle = await fixture.db.prisma.referral.findMany({
    where: { state: 'RECEIVED' },
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, receivedAt: true },
  });
  expect(results).toEqual(oracle.map(({ id }) => id));
  expect(new Set(oracle.map(({ receivedAt }) => receivedAt.toISOString())).size).toBe(1);
  expect(results).toEqual(expect.arrayContaining(rows));
  expect(new Set(results).size).toBe(results.length);
});
