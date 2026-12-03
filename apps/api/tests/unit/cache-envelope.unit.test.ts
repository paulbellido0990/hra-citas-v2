import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

const envelopePath = '../../src/shared/cache/' + 'cache-envelope.js';
const keyPath = '../../src/shared/cache/' + 'cache-key.js';
const hra = '00000000-0000-4000-8000-000000000001';
const itemId = '00000000-0000-4000-8000-000000000002';
const vectorDigest = 'a'.repeat(64);
const now = new Date('2026-12-03T12:00:01.000Z');
const item = {
  id: itemId,
  establishmentId: hra,
  code: 'SYN-01',
  name: 'Synthetic specialty',
  description: null,
  isActive: true,
  deactivatedAt: null,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
};

describe('SPEC-009 closed envelope and canonical identities (T018/T019)', () => {
  it('uses existing parsers, defaults, ordered nulls and digest-only keys without Redis hash tags', async () => {
    const { canonicalCacheQuery, buildCacheKey } = await import(keyPath);
    const a = canonicalCacheQuery('rooms', hra.toUpperCase(), {});
    const b = canonicalCacheQuery('rooms', hra, { limit: '20' });
    expect(a.queryDigest).toBe(b.queryDigest);
    expect(a.queryDigest).toBe(
      createHash('sha256')
        .update(JSON.stringify(['rooms', hra, null, null, null, null, null, 20]))
        .digest('hex'),
    );
    expect(
      canonicalCacheQuery('rooms', hra, { specialtyId: itemId.toUpperCase() }).queryDigest,
    ).toBe(canonicalCacheQuery('rooms', hra, { specialtyId: itemId }).queryDigest);
    expect(canonicalCacheQuery('rooms', hra, { specialtyId: itemId }).queryDigest).not.toBe(
      a.queryDigest,
    );
    const search = canonicalCacheQuery('specialties', hra, { search: '  Synthetic   specialty  ' });
    expect(search.eligible).toBe(false);
    expect(search.queryDigest).toBe(
      canonicalCacheQuery('specialties', hra, { search: 'Synthetic specialty' }).queryDigest,
    );
    const key = buildCacheKey(itemId, 'rooms', vectorDigest, a.queryDigest);
    expect(key).toBe(`hra:spec009:${itemId}:v1:rooms:${vectorDigest}:${a.queryDigest}`);
    expect(key).not.toMatch(/[{}]|Synthetic|specialtyId/);
    expect(() => canonicalCacheQuery('offer', hra, { limit: '101' })).toThrow();
    expect(() => canonicalCacheQuery('specialties', hra, { search: '' })).toThrow();
    expect(() => canonicalCacheQuery('rooms', hra, { password: 'PRIVATE_SENTINEL' })).toThrow();
    expect(() => canonicalCacheQuery('rooms', hra, { cursor: itemId })).toThrow(/cursor/i);
    expect(canonicalCacheQuery('rooms', hra, { cursor: itemId }, true).queryDigest).not.toBe(
      a.queryDigest,
    );
    expect(() => buildCacheKey(itemId, 'rooms', 'raw-private-filter', a.queryDigest)).toThrow();
  });

  it('accepts only a fresh matching institutional projection and never renews it on hits', async () => {
    const { canonicalCacheQuery } = await import(keyPath);
    const { encodeCacheEnvelope, decodeCacheEnvelope } = await import(envelopePath);
    const query = canonicalCacheQuery('specialties', hra, {});
    const expected = { ...query, vectorDigest };
    const payload = { items: [item], nextCursor: null };
    const raw = encodeCacheEnvelope(
      expected,
      payload,
      '2026-12-03T12:00:00.000Z',
      '2026-12-03T12:30:00.000Z',
    );
    const first = decodeCacheEnvelope(raw, expected, now);
    expect(first?.payload).toEqual(payload);
    expect(first?.payloadBytes).toBe(Buffer.byteLength(JSON.stringify(payload)));
    expect(decodeCacheEnvelope(raw, expected, new Date('2026-12-03T12:29:59Z'))?.validUntil).toBe(
      first?.validUntil,
    );
    expect(decodeCacheEnvelope(raw, expected, new Date(first!.validUntil))).toBeNull();
    expect(decodeCacheEnvelope(raw, { ...expected, vectorDigest: 'b'.repeat(64) }, now)).toBeNull();
    expect(decodeCacheEnvelope(raw, { ...expected, family: 'rooms' }, now)).toBeNull();
    expect(decodeCacheEnvelope(raw, { ...expected, queryDigest: 'c'.repeat(64) }, now)).toBeNull();
    expect(decodeCacheEnvelope('not JSON', expected, now)).toBeNull();
    expect(decodeCacheEnvelope(null, expected, now)).toBeNull();
  });

  it.each([
    ['unknown version', { schemaVersion: 2 }],
    ['extra credentials', { password: 'PRIVATE_PASSWORD_SENTINEL' }],
    ['missing payload', { payload: null }],
    ['wrong byte size', { payloadBytes: 1 }],
    ['future origin', { observedAt: '2026-12-04T00:00:00Z' }],
    ['expired', { validUntil: '2026-12-03T12:00:01.000Z' }],
    ['too long validity', { validUntil: '2026-12-03T13:00:00.000Z' }],
    ['invalid date', { observedAt: '2026-02-30T12:00:00.000Z' }],
  ])(
    'rejects %s as miss, without inventing an empty successful response',
    async (_label, mutation) => {
      const { canonicalCacheQuery } = await import(keyPath);
      const { encodeCacheEnvelope, decodeCacheEnvelope } = await import(envelopePath);
      const expected = { ...canonicalCacheQuery('specialties', hra, {}), vectorDigest };
      const raw = encodeCacheEnvelope(
        expected,
        { items: [item], nextCursor: null },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:30:00.000Z',
      );
      expect(
        decodeCacheEnvelope(JSON.stringify({ ...JSON.parse(raw), ...mutation }), expected, now),
      ).toBeNull();
    },
  );

  it.each(['patientId', 'email', 'contactChannel', 'cookie', 'csrf', 'session', 'seal'])(
    'rejects private property %s within a DTO',
    async (field) => {
      const { canonicalCacheQuery } = await import(keyPath);
      const { encodeCacheEnvelope } = await import(envelopePath);
      const expected = { ...canonicalCacheQuery('specialties', hra, {}), vectorDigest };
      expect(
        encodeCacheEnvelope(
          expected,
          { items: [{ ...item, [field]: 'PRIVATE_SENTINEL' }], nextCursor: null },
          '2026-12-03T12:00:00.000Z',
          '2026-12-03T12:30:00.000Z',
        ),
      ).toBeNull();
    },
  );

  it('checks page cardinality, scope, UTF8 bytes and the complete 65536 byte envelope ceiling', async () => {
    const { canonicalCacheQuery } = await import(keyPath);
    const { encodeCacheEnvelope } = await import(envelopePath);
    const expected = { ...canonicalCacheQuery('specialties', hra, { limit: '1' }), vectorDigest };
    const args = ['2026-12-03T12:00:00.000Z', '2026-12-03T12:30:00.000Z'];
    expect(
      encodeCacheEnvelope(expected, { items: [item, item], nextCursor: null }, ...args),
    ).toBeNull();
    expect(
      encodeCacheEnvelope(
        expected,
        { items: [{ ...item, establishmentId: itemId }], nextCursor: null },
        ...args,
      ),
    ).toBeNull();
    expect(
      encodeCacheEnvelope(
        expected,
        { items: [{ ...item, name: 'x'.repeat(65536) }], nextCursor: null },
        ...args,
      ),
    ).toBeNull();
    const raw = encodeCacheEnvelope(
      expected,
      { items: [{ ...item, name: 'Especialidad sintética' }], nextCursor: null },
      ...args,
    );
    expect(JSON.parse(raw).payloadBytes).toBe(
      Buffer.byteLength(JSON.stringify(JSON.parse(raw).payload)),
    );
    const largeExpected = {
      ...canonicalCacheQuery('specialties', hra, { limit: '100' }),
      vectorDigest,
    };
    const items = Array.from({ length: 100 }, (_, i) => ({
      ...item,
      id: `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`,
      name: 'N'.repeat(120),
      description: 'D'.repeat(300),
    }));
    expect(encodeCacheEnvelope(largeExpected, { items, nextCursor: null }, ...args)).toBeNull();
  });

  it('accepts exactly 65536 UTF8 bytes and rejects the next byte without truncating', async () => {
    const { canonicalCacheQuery } = await import(keyPath);
    const { encodeCacheEnvelope, decodeCacheEnvelope } = await import(envelopePath);
    const expected = { ...canonicalCacheQuery('specialties', hra, { limit: '100' }), vectorDigest };
    const payload = {
      items: Array.from({ length: 100 }, (_, i) => ({
        ...item,
        id: `00000000-0000-4000-8000-${i.toString().padStart(12, '0')}`,
        name: 'N'.repeat(120),
        description: '',
      })),
      nextCursor: null,
    };
    const times = ['2026-12-03T12:00:00.000Z', '2026-12-03T12:30:00.000Z'];
    const base = encodeCacheEnvelope(expected, payload, ...times);
    let remaining = 65536 - Buffer.byteLength(base);
    for (const row of payload.items) {
      const length = Math.min(300, remaining);
      row.description = 'D'.repeat(length);
      remaining -= length;
    }
    expect(remaining).toBe(0);
    const exact = encodeCacheEnvelope(expected, payload, ...times);
    expect(Buffer.byteLength(exact)).toBe(65536);
    expect(decodeCacheEnvelope(Buffer.from(exact), expected, now)).not.toBeNull();
    payload.items.find((row) => row.description.length < 300)!.description += 'X';
    expect(encodeCacheEnvelope(expected, payload, ...times)).toBeNull();
    expect(
      decodeCacheEnvelope(Buffer.concat([Buffer.from(exact), Buffer.from(' ')]), expected, now),
    ).toBeNull();
  });

  it('validates both nonempty rooms and the bound opaque offer cursor without persisting asOf', async () => {
    const { canonicalCacheQuery } = await import(keyPath);
    const { encodeCacheEnvelope, decodeCacheEnvelope } = await import(envelopePath);
    const times = ['2026-12-03T12:00:00.000Z', '2026-12-03T12:00:05.000Z'];
    const room = Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'description'));
    Object.assign(room, {
      specialtyId: itemId,
      specialtyCode: 'SYN-01',
      specialtyName: 'Synthetic specialty',
      internalLocation: 'Synthetic floor',
    });
    const rooms = { ...canonicalCacheQuery('rooms', hra, {}), vectorDigest };
    expect(
      encodeCacheEnvelope(rooms, { items: [room], nextCursor: null }, ...times),
    ).not.toBeNull();
    const offer = {
      ...canonicalCacheQuery('offer', hra, { limit: '1', date: '2026-12-03' }),
      vectorDigest,
    };
    const slot = {
      id: itemId,
      physicianId: itemId,
      specialtyId: hra,
      physicianName: 'Synthetic physician',
      specialtyName: 'Synthetic specialty',
      establishment: 'HRA',
      date: '2026-12-03',
      startsAt: '2026-12-03T12:05:00.000Z',
      endsAt: '2026-12-03T12:25:00.000Z',
    };
    const cursor = Buffer.from(
      JSON.stringify({ id: slot.id, startsAt: slot.startsAt, binding: offer.offerBinding }),
    ).toString('base64url');
    const payload = { items: [slot], total: 2, nextCursor: cursor, zone: 'America/Lima' };
    const raw = encodeCacheEnvelope(offer, payload, ...times);
    expect(decodeCacheEnvelope(raw, offer, now)?.payload).toEqual(payload);
    expect(encodeCacheEnvelope(offer, { ...payload, nextCursor: 'invalid' }, ...times)).toBeNull();
    expect(encodeCacheEnvelope(offer, { ...payload, total: 0 }, ...times)).toBeNull();
    expect(
      encodeCacheEnvelope(
        offer,
        { ...payload, items: [{ ...slot, patientId: 'PRIVATE_SENTINEL' }] },
        ...times,
      ),
    ).toBeNull();
    expect(encodeCacheEnvelope(offer, { ...payload, zone: 'UTC' }, ...times)).toBeNull();
    const corrupt = Buffer.from(raw);
    corrupt[corrupt.indexOf('Synthetic')] = 0xff;
    expect(decodeCacheEnvelope(corrupt, offer, now)).toBeNull();
  });

  it('bounds empty results and offer projections to five seconds, strips no unexpected data, and applies only negative TTL jitter', async () => {
    const { canonicalCacheQuery } = await import(keyPath);
    const { encodeCacheEnvelope, cacheTtlMs } = await import(envelopePath);
    const expected = { ...canonicalCacheQuery('specialties', hra, {}), vectorDigest };
    expect(
      encodeCacheEnvelope(
        expected,
        { items: [], nextCursor: null },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:00:05.000Z',
      ),
    ).not.toBeNull();
    expect(
      encodeCacheEnvelope(
        expected,
        { items: [], nextCursor: null },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:00:05.001Z',
      ),
    ).toBeNull();
    expect(cacheTtlMs('specialties', false, 0)).toBe(1800000);
    expect(cacheTtlMs('specialties', false, 1)).toBe(1620000);
    expect(cacheTtlMs('offer', false, 0)).toBe(5000);
    expect(cacheTtlMs('rooms', true, 1)).toBe(4500);
    const offer = { ...canonicalCacheQuery('offer', hra, {}), vectorDigest };
    expect(
      encodeCacheEnvelope(
        offer,
        { items: [], total: 0, nextCursor: null, zone: 'America/Lima' },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:00:05.000Z',
      ),
    ).not.toBeNull();
    expect(
      encodeCacheEnvelope(
        offer,
        {
          items: [],
          total: 0,
          nextCursor: null,
          zone: 'America/Lima',
          asOf: '2026-12-03T12:00:00.000Z',
        },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:00:05.000Z',
      ),
    ).toBeNull();
    expect(
      encodeCacheEnvelope(
        offer,
        { items: [], total: -1, nextCursor: null, zone: 'America/Lima' },
        '2026-12-03T12:00:00.000Z',
        '2026-12-03T12:00:05.000Z',
      ),
    ).toBeNull();
  });
});
