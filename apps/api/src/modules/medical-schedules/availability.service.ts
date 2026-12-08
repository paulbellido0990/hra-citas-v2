import { offerValidUntil } from '../../shared/cache/offer-validity.js';
import { z } from 'zod';
import { invalid } from './scheduling-validation.js';
import { Prisma } from '../../generated/prisma/client.js';

export function schedulingEligibility(
  now: Date | Prisma.Sql,
  use: 'offer' | 'care' = 'offer',
  careSlotId?: string | Prisma.Sql,
) {
  // The same candidate/eligibility relation drives reads and persistent invalidation.
  return Prisma.sql`
    WITH settings AS (SELECT ${
      careSlotId
        ? Prisma.sql`LEAST(${now}::timestamptz, (SELECT starts_at FROM availability_slots WHERE id=${careSlotId}::uuid))`
        : Prisma.sql`${now}::timestamptz`
    } AS at),
    live_policy AS (
      SELECT p.*, t.at, (t.at AT TIME ZONE p.zone)::date AS today
      FROM scheduling_policy_revisions p CROSS JOIN settings t
      WHERE p.effective_from<=t.at AND (p.effective_until IS NULL OR p.effective_until>t.at)
    ),
    occupied AS (
      SELECT r.physician_id,r.local_date,ow.code, sum(r.capacity) AS capacity
      FROM schedule_occupancies o
      JOIN schedules s ON s.id=o.schedule_id
      JOIN schedule_revisions r ON r.id=s.current_revision_id
      JOIN scheduling_shift_windows ow ON ow.id=r.shift_id
      GROUP BY r.physician_id,r.local_date,ow.code
    ),
    candidates AS (
      SELECT a.id, a.physician_id, a.specialty_id, a.starts_at, a.ends_at,
        current.local_date, ph.display_name, sp.name AS specialty_name,
        (
          p.id IS NOT NULL AND win.id IS NOT NULL AND occupied.capacity <= win.max_capacity
          ${use === 'offer' ? Prisma.sql`AND current.local_date >= p.today AND current.local_date < p.today + p.horizon_days` : Prisma.empty}
          AND (
            (cal.id IS NULL AND extract(isodow FROM current.local_date)::int = ANY(p.weekdays))
            OR (cal.mode='OPEN' AND win.code=ANY(cal.shift_codes))
          )
          AND (current.starts_at AT TIME ZONE p.zone)::time >= win.start_local
          AND (current.ends_at AT TIME ZONE p.zone)::time <= win.end_local
          AND a.ends_at-a.starts_at=make_interval(mins=>p.slot_minutes)
          AND occ.schedule_id IS NOT NULL
          AND ph.is_active AND sp.is_active AND rm.is_active AND rm.specialty_id=sp.id
          AND ps.is_active IS TRUE
          AND COALESCE(
            (SELECT range_agg(tstzrange(pa.starts_at,pa.ends_at,'[)'))
             FROM physician_availability pa WHERE pa.physician_id=a.physician_id
               AND pa.local_date=current.local_date AND pa.is_active),
            '{}'::tstzmultirange
          ) @> tstzrange(a.starts_at,a.ends_at,'[)')
          AND NOT EXISTS (
            SELECT 1 FROM schedule_exceptions e
            WHERE e.ended_at IS NULL AND (e.schedule_id=s.id OR e.physician_id=a.physician_id OR e.room_id=a.room_id)
              AND e.starts_at<a.ends_at AND a.starts_at<e.ends_at
          )
        ) IS TRUE AS valid
      FROM schedules s
      JOIN schedule_revisions current ON current.id=s.current_revision_id
      JOIN schedule_revision_slots rs ON rs.revision_id=current.id
      JOIN availability_slots a ON a.id=rs.slot_id
      JOIN physicians ph ON ph.id=a.physician_id
      JOIN specialties sp ON sp.id=a.specialty_id
      JOIN consultation_rooms rm ON rm.id=a.room_id
      JOIN scheduling_shift_windows original ON original.id=current.shift_id
      LEFT JOIN physician_specialties ps ON ps.physician_id=ph.id AND ps.specialty_id=sp.id
      LEFT JOIN schedule_occupancies occ ON occ.schedule_id=s.id
      LEFT JOIN live_policy p ON p.establishment_id=s.establishment_id
      LEFT JOIN scheduling_shift_windows win ON win.policy_id=p.id AND win.code=original.code
      LEFT JOIN scheduling_calendar_overrides cal ON cal.policy_id=p.id AND cal.local_date=current.local_date
      LEFT JOIN occupied ON occupied.physician_id=ph.id AND occupied.local_date=current.local_date AND occupied.code=original.code
      CROSS JOIN settings t
      WHERE s.state='PUBLISHED' ${use === 'offer' ? Prisma.sql`AND a.starts_at>t.at` : Prisma.empty}
    )
  `;
}

export async function suppressIneligibleSlots(
  tx: Prisma.TransactionClient,
  now: Date,
  reason: string,
) {
  await tx.$executeRaw`
    ${schedulingEligibility(now)}
    INSERT INTO slot_suppressions(slot_id,suppressed_at,reason_code)
    SELECT id,${now},${reason} FROM candidates WHERE NOT valid
    ON CONFLICT DO NOTHING
  `;
}

export const eligibleOffer = Prisma.sql`
  c.valid
  AND NOT EXISTS (SELECT 1 FROM slot_suppressions WHERE slot_id = c.id)
`;

export const bookableOffer = Prisma.sql`
  ${eligibleOffer}
  AND NOT EXISTS (SELECT 1 FROM appointment_occupancies WHERE slot_id = c.id)
`;

export interface OfferFilters {
  date?: string;
  physicianId?: string;
  specialtyId?: string;
  cursor?: string;
  limit: number;
}
interface Cursor {
  id: string;
  startsAt: string;
  binding: string;
}
interface OfferItem {
  id: string;
  physicianId: string;
  specialtyId: string;
  physicianName: string;
  specialtyName: string;
  establishment: 'HRA';
  date: string;
  startsAt: string;
  endsAt: string;
}
function decodeCursor(raw: string, binding: string): Cursor {
  try {
    const cursor = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (
      !z.uuid().safeParse(cursor.id).success ||
      !z.iso.datetime().safeParse(cursor.startsAt).success ||
      cursor.binding !== binding ||
      Buffer.from(JSON.stringify(cursor)).toString('base64url') !== raw
    )
      throw new Error();
    return cursor;
  } catch {
    return invalid('El cursor no corresponde a esta consulta.');
  }
}
export async function listAvailabilitySnapshot(
  tx: Prisma.TransactionClient,
  now: Date,
  filters: OfferFilters,
) {
  const { date, physicianId, specialtyId, limit } = filters;
  const binding = JSON.stringify([date ?? null, physicianId ?? null, specialtyId ?? null]);
  const cursor = filters.cursor ? decodeCursor(filters.cursor, binding) : undefined;
  const conditions = [bookableOffer];
  if (date) conditions.push(Prisma.sql`c.local_date=${date}::date`);
  if (physicianId) conditions.push(Prisma.sql`c.physician_id=${physicianId}::uuid`);
  if (specialtyId) conditions.push(Prisma.sql`c.specialty_id=${specialtyId}::uuid`);
  const bound = cursor
    ? Prisma.sql`WHERE (starts_at,id)>(${cursor.startsAt}::timestamptz,${cursor.id}::uuid)`
    : Prisma.empty;
  const [row] = await tx.$queryRaw<
    [{ total: number; items: OfferItem[]; anchorExists: boolean; nextBoundary: Date | null }]
  >`
    ${schedulingEligibility(now)},
    matches AS (
      SELECT c.* FROM candidates c
      WHERE ${Prisma.join(conditions, ' AND ')}
    ), page AS (
      SELECT * FROM matches ${bound} ORDER BY starts_at,id LIMIT ${limit + 1}
    )
    SELECT LEAST(
      (SELECT min(starts_at) FROM matches),
      (((${now}::timestamptz AT TIME ZONE 'America/Lima')::date+1)::timestamp AT TIME ZONE 'America/Lima'),
      (SELECT min(boundary) FROM (
        SELECT effective_from AS boundary FROM scheduling_policy_revisions WHERE effective_from>${now}
        UNION ALL SELECT effective_until FROM scheduling_policy_revisions WHERE effective_until>${now}
      ) AS boundaries)
    ) AS "nextBoundary",
      (SELECT count(*)::int FROM matches) AS total,
      ${cursor ? Prisma.sql`EXISTS (SELECT 1 FROM availability_slots WHERE id=${cursor.id}::uuid AND starts_at=${cursor.startsAt}::timestamptz)` : Prisma.sql`true`} AS "anchorExists",
      (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'id',id,'physicianId',physician_id,'specialtyId',specialty_id,'physicianName',display_name,
        'specialtyName',specialty_name,'establishment','HRA','date',local_date,
        'startsAt',to_char(starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'endsAt',to_char(ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) ORDER BY starts_at,id),'[]'::jsonb) FROM page) AS items
  `;
  if (!row.anchorExists) invalid('El cursor no corresponde a un cupo.');
  const items = row.items.slice(0, limit),
    last = items.at(-1);
  const nextCursor =
    row.items.length > limit && last
      ? Buffer.from(JSON.stringify({ id: last.id, startsAt: last.startsAt, binding })).toString(
          'base64url',
        )
      : null;
  return {
    page: { items, nextCursor, total: row.total, asOf: now.toISOString(), zone: 'America/Lima' },
    validUntil: offerValidUntil(now, row.nextBoundary),
  };
}

export type AvailabilitySnapshot = Awaited<ReturnType<typeof listAvailabilitySnapshot>>;
export async function listAvailability(
  tx: Prisma.TransactionClient,
  now: Date,
  filters: OfferFilters,
) {
  return (await listAvailabilitySnapshot(tx, now, filters)).page;
}
/** Same cursor binding/anchor rule as the canonical page; no eligibility query
 * or payload is duplicated on a hit. Must run under the caller's authorization. */
export async function availabilityScope(tx: Prisma.TransactionClient, filters: OfferFilters) {
  const binding = JSON.stringify([
    filters.date ?? null,
    filters.physicianId ?? null,
    filters.specialtyId ?? null,
  ]);
  if (filters.cursor) {
    const cursor = decodeCursor(filters.cursor, binding);
    const [anchor] = await tx.$queryRaw<
      { present: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM availability_slots WHERE id=${cursor.id}::uuid AND starts_at=${cursor.startsAt}::timestamptz) AS present`;
    if (!anchor?.present) invalid('El cursor no corresponde a un cupo.');
  }
  return (
    (await tx.hraEstablishment.findUnique({ where: { singletonKey: 1 }, select: { id: true } }))
      ?.id ?? null
  );
}
