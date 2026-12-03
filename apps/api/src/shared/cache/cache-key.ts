import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  activeRoomsQuerySchema,
  activeSpecialtiesQuerySchema,
} from '../../modules/catalogs/catalog-validation.js';
import { offerQuery } from '../../modules/medical-schedules/scheduling-validation.js';
import type { CacheFamily } from './cache-generations.js';

export interface CanonicalCacheQuery {
  family: CacheFamily;
  establishmentId: string;
  queryDigest: string;
  limit: number;
  eligible: boolean;
  offerBinding: string | null;
}
export const cacheDigest = z.string().regex(/^[0-9a-f]{64}$/);
const canonicalUuid = z.uuid().transform((value) => value.toLowerCase());

/** Domain parsers remain authoritative. A cursor also needs the domain's SQL
 * anchor/relationship validation before any shared cache lookup is allowed. */
export function canonicalCacheQuery(
  family: CacheFamily,
  establishmentId: string,
  input: unknown,
  cursorValidated = false,
): CanonicalCacheQuery {
  const establishment = canonicalUuid.parse(establishmentId);
  const schemas = {
    specialties: activeSpecialtiesQuerySchema,
    rooms: activeRoomsQuerySchema,
    offer: offerQuery,
  };
  const query = schemas[family].parse(input);
  if (query.cursor && !cursorValidated)
    throw new Error('Domain cursor validation is required before cache lookup.');
  const date = 'date' in query ? (query.date ?? null) : null;
  const physicianId = 'physicianId' in query ? (query.physicianId ?? null) : null;
  const specialtyId = 'specialtyId' in query ? (query.specialtyId ?? null) : null;
  const search = 'search' in query ? (query.search ?? null) : null;
  const limit = query.limit ?? 20;
  const tuple = [
    family,
    establishment,
    date,
    physicianId,
    specialtyId,
    search,
    query.cursor ?? null,
    limit,
  ];
  return {
    family,
    establishmentId: establishment,
    queryDigest: createHash('sha256').update(JSON.stringify(tuple)).digest('hex'),
    limit,
    eligible: search === null || search === '',
    offerBinding: family === 'offer' ? JSON.stringify([date, physicianId, specialtyId]) : null,
  };
}

export function buildCacheKey(
  runId: string,
  family: CacheFamily,
  vectorDigest: string,
  queryDigest: string,
) {
  const run = canonicalUuid.parse(runId);
  z.enum(['specialties', 'rooms', 'offer']).parse(family);
  return `hra:spec009:${run}:v1:${family}:${cacheDigest.parse(vectorDigest)}:${cacheDigest.parse(queryDigest)}`;
}
