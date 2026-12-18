import { httpClient } from '../../shared/api/httpClient';
import { createIdempotencyKey } from '../catalogs/catalogs.api';

const base = '/admin/scheduling';
export const routes = {
  physicians: base + '/physicians',
  publicPhysicians: '/scheduling/physicians',
  policy: base + '/policy',
  schedules: base + '/schedules',
  exceptions: base + '/exceptions',
  availability: '/scheduling/availability',
  audit: base + '/audit',
};

export type PublicPhysicianRoom = {
  id: string;
  code: string;
  name: string;
  internalLocation: string;
};

export type PublicPhysicianSpecialty = {
  id: string;
  code: string;
  name: string;
  description: string;
  rooms: PublicPhysicianRoom[];
};

export type PublicPhysician = {
  id: string;
  code: string;
  displayName: string;
  specialties: PublicPhysicianSpecialty[];
};

export type PublicPhysicianDirectory = {
  items: PublicPhysician[];
  total: number;
};

export type Window = { date: string; startLocal: string; endLocal: string };
export type Physician = {
  id: string;
  version: number;
  code: string;
  displayName: string;
  specialtyIds: string[];
  isActive: boolean;
  availability: Window[];
};
export type Schedule = Window & {
  id: string;
  version: number;
  shiftCode: string;
  physicianId: string;
  specialtyId: string;
  roomId: string;
  capacity: number;
  state: 'PREPARED' | 'PUBLISHED' | 'WITHDRAWN';
};
export type Exception = Window & {
  id: string;
  targetType: 'SCHEDULE' | 'PHYSICIAN' | 'ROOM';
  targetId: string;
  endedAt: string | null;
};
export type Slot = {
  id: string;
  physicianName: string;
  specialtyName: string;
  date: string;
  startsAt: string;
  endsAt: string;
};
export type Page<T> = { items: T[]; nextCursor: string | null };
export type Offer = Page<Slot> & { total: number; asOf: string };
export type Shift = { code: string; startLocal: string; endLocal: string; maxCapacity: number };
export type Override =
  { date: string; mode: 'CLOSED' } | { date: string; mode: 'OPEN'; shiftCodes: string[] };
export type Policy = {
  version: number;
  zone: 'America/Lima';
  horizonDays: number;
  slotMinutes: number;
  weekdays: number[];
  effectiveUntil: string | null;
  shifts: Shift[];
  overrides: Override[];
};

export async function get<T>(route: string, params: Record<string, string | undefined> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  return (await httpClient.get<T>(query.size ? route + '?' + query.toString() : route)).data;
}

export async function change<T>(method: 'post' | 'put' | 'patch', route: string, body: object) {
  return (
    await httpClient[method]<T, object>(route, body, {
      idempotencyKey: createIdempotencyKey('scheduling'),
    })
  ).data;
}

export async function all<T>(load: (cursor?: string) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await load(cursor);
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    if (cursor && seen.has(cursor)) throw new Error('Cursor repetido.');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return items;
}
