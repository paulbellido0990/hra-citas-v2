import { z } from 'zod';
import { cacheDigest, type CanonicalCacheQuery } from './cache-key.js';
import type { CacheFamily } from './cache-generations.js';

const uuid = z.uuid();
const utc = z.iso.datetime();
const code = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/);
const name = z.string().min(3).max(120);
const catalogFields = {
  id: uuid,
  establishmentId: uuid,
  code,
  name,
  isActive: z.literal(true),
  deactivatedAt: z.null(),
  createdAt: utc,
  updatedAt: utc,
};
const specialty = z.strictObject({ ...catalogFields, description: z.string().max(300).nullable() });
const room = z.strictObject({
  ...catalogFields,
  specialtyId: uuid,
  specialtyCode: code,
  specialtyName: name,
  internalLocation: z.string().min(3).max(160),
});
const offerItem = z
  .strictObject({
    id: uuid,
    physicianId: uuid,
    specialtyId: uuid,
    physicianName: name,
    specialtyName: name,
    establishment: z.literal('HRA'),
    date: z.iso.date(),
    startsAt: utc,
    endsAt: utc,
  })
  .refine((row) => Date.parse(row.endsAt) > Date.parse(row.startsAt));
const catalogPage = (item: typeof specialty | typeof room) =>
  z.strictObject({ items: z.array(item).max(100), nextCursor: uuid.nullable() });
const offerPage = z.strictObject({
  items: z.array(offerItem).max(100),
  total: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  nextCursor: z.string().min(1).max(1024).nullable(),
  zone: z.literal('America/Lima'),
});
const payloadSchemas = {
  specialties: catalogPage(specialty),
  rooms: catalogPage(room),
  offer: offerPage,
};
const envelopeSchema = z.strictObject({
  schemaVersion: z.literal(1),
  family: z.enum(['specialties', 'rooms', 'offer']),
  vectorDigest: cacheDigest,
  queryDigest: cacheDigest,
  observedAt: utc,
  validUntil: utc,
  payload: z.unknown(),
  payloadBytes: z.number().int().nonnegative().max(65536),
});
export type CacheContext = CanonicalCacheQuery & { vectorDigest: string };
export type CachePayload = z.infer<ReturnType<typeof catalogPage>> | z.infer<typeof offerPage>;
export type CacheEnvelope = Omit<z.infer<typeof envelopeSchema>, 'payload'> & {
  payload: CachePayload;
};

export function cacheTtlMs(family: CacheFamily, empty: boolean, random = Math.random()) {
  if (!Number.isFinite(random) || random < 0 || random > 1)
    throw new Error('Invalid cache jitter.');
  const ceiling = family === 'offer' || empty ? 5000 : 1800000;
  return Math.floor(ceiling * (1 - random * 0.1));
}

function validate(candidate: unknown, expected: CacheContext, now: Date): CacheEnvelope | null {
  const parsed = envelopeSchema.safeParse(candidate);
  if (
    !parsed.success ||
    !Number.isFinite(now.getTime()) ||
    !expected.eligible ||
    !Number.isInteger(expected.limit) ||
    expected.limit < 1 ||
    expected.limit > 100
  )
    return null;
  const envelope = parsed.data;
  if (
    envelope.family !== expected.family ||
    envelope.vectorDigest !== expected.vectorDigest ||
    envelope.queryDigest !== expected.queryDigest
  )
    return null;
  const page = payloadSchemas[envelope.family].safeParse(envelope.payload);
  if (!page.success) return null;
  const payload = page.data;
  if (
    payload.items.length > expected.limit ||
    new Set(payload.items.map((row) => row.id)).size !== payload.items.length
  )
    return null;
  if (
    payload.items.some(
      (row) => 'establishmentId' in row && row.establishmentId !== expected.establishmentId,
    )
  )
    return null;
  if ('total' in payload && payload.total < payload.items.length) return null;
  if (payload.nextCursor !== null) {
    const last = payload.items.at(-1);
    if (!last || payload.items.length !== expected.limit) return null;
    if (envelope.family === 'offer') {
      try {
        const value = JSON.parse(Buffer.from(payload.nextCursor, 'base64url').toString('utf8'));
        const cursor = z
          .strictObject({ id: uuid, startsAt: utc, binding: z.string() })
          .parse(value);
        if (
          cursor.id !== last.id ||
          !('startsAt' in last) ||
          cursor.startsAt !== last.startsAt ||
          cursor.binding !== expected.offerBinding ||
          Buffer.from(JSON.stringify(cursor)).toString('base64url') !== payload.nextCursor
        )
          return null;
      } catch {
        return null;
      }
    } else if (payload.nextCursor !== last.id) return null;
  }
  const observed = Date.parse(envelope.observedAt),
    until = Date.parse(envelope.validUntil);
  if (
    observed > now.getTime() ||
    until <= now.getTime() ||
    until <= observed ||
    until - observed > cacheTtlMs(envelope.family, payload.items.length === 0, 0)
  )
    return null;
  if (envelope.payloadBytes !== Buffer.byteLength(JSON.stringify(payload), 'utf8')) return null;
  return { ...envelope, payload };
}

/** Input is a projection, never an HTTP response, authorization or error. */
export function encodeCacheEnvelope(
  expected: CacheContext,
  payload: unknown,
  observedAt: string,
  validUntil: string,
): string | null {
  try {
    const candidate = {
      schemaVersion: 1,
      family: expected.family,
      vectorDigest: expected.vectorDigest,
      queryDigest: expected.queryDigest,
      observedAt,
      validUntil,
      payload,
      payloadBytes: Buffer.byteLength(JSON.stringify(payload), 'utf8'),
    };
    const envelope = validate(candidate, expected, new Date(observedAt));
    if (!envelope) return null;
    const raw = JSON.stringify(envelope);
    return Buffer.byteLength(raw, 'utf8') <= 65536 ? raw : null;
  } catch {
    return null;
  }
}

/** Fixed observedAt/validUntil are never renewed by a hit. The caller supplies
 * the current primary gate time (including elapsed monotonic delivery time). */
export function decodeCacheEnvelope(
  raw: string | Buffer | null,
  expected: CacheContext,
  now: Date,
): CacheEnvelope | null {
  if (raw === null || Buffer.byteLength(raw) > 65536) return null;
  try {
    const text =
      typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true }).decode(raw);
    return validate(JSON.parse(text), expected, now);
  } catch {
    return null;
  }
}
